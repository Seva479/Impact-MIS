import type { DatabaseSync } from 'node:sqlite';

export const BACKUP_TABLES = [
  'organizations',
  'users',
  'districts',
  'talukas',
  'villages',
  'projects',
  'activities',
  'targets',
  'user_assignments',
  'grants',
  'uc_budget_heads',
  'financial_transactions',
  'daily_activity_entries',
  'form_templates',
  'form_fields',
  'dashboard_widgets',
  'form_submissions',
  'scheduled_reports',
] as const;

export type BackupTableName = (typeof BACKUP_TABLES)[number];

export interface WorkspaceBackupChunk {
  id: string;
  ngoId: string;
  tableName: BackupTableName;
  chunkIndex: number;
  rowCount: number;
  rows: Record<string, string | number | boolean | null>[];
}

const TABLE_COLUMNS: Record<BackupTableName, readonly string[]> = {
  organizations: [
    'id',
    'name',
    'slug',
    'registration_number',
    'pan_or_tax_id',
    'email',
    'phone',
    'website',
    'mission',
    'vision',
    'address_line1',
    'city',
    'district',
    'state',
    'country',
    'postal_code',
    'status',
    'subscription_tier',
    'logo_url',
    'photo_url',
    'storage_mode',
    'drive_email',
    'drive_folder_id',
    'drive_folder_name',
    'drive_auto_backup',
    'last_drive_backup_at',
    'created_at',
  ],
  users: [
    'id',
    'organization_id',
    'email',
    'password_hash',
    'full_name',
    'phone',
    'role',
    'designation',
    'is_reporting_officer',
    'reporting_to_id',
    'is_active',
    'created_at',
  ],
  districts: ['id', 'organization_id', 'name', 'state'],
  talukas: ['id', 'organization_id', 'district_id', 'name'],
  villages: [
    'id',
    'organization_id',
    'district_id',
    'taluka_id',
    'name',
    'latitude',
    'longitude',
    'population',
    'total_households',
  ],
  projects: [
    'id',
    'organization_id',
    'code',
    'name',
    'description',
    'sector',
    'donor_name',
    'start_date',
    'end_date',
    'total_budget',
    'currency',
    'status',
    'manager_id',
    'created_at',
  ],
  activities: ['id', 'organization_id', 'project_id', 'code', 'name', 'unit', 'category'],
  targets: [
    'id',
    'organization_id',
    'project_id',
    'activity_id',
    'village_id',
    'geo_level',
    'level',
    'title',
    'unit',
    'target_quantity',
    'target_beneficiaries',
    'period_start',
    'period_end',
  ],
  user_assignments: [
    'id',
    'organization_id',
    'user_id',
    'project_id',
    'district_id',
    'taluka_id',
    'village_id',
    'can_view',
    'can_submit',
    'can_verify',
    'assigned_at',
  ],
  grants: [
    'id',
    'organization_id',
    'name',
    'donor_name',
    'budget_head',
    'fund_type',
    'sanctioned_amount',
    'period_start',
    'period_end',
    'project_id',
    'district_id',
    'village_id',
    'status',
    'created_by_id',
    'created_at',
  ],
  uc_budget_heads: ['id', 'organization_id', 'name', 'uc_category', 'created_at'],
  financial_transactions: [
    'id',
    'organization_id',
    'project_id',
    'activity_id',
    'grant_id',
    'budget_head',
    'uc_category',
    'fund_type',
    'village_id',
    'district_id',
    'payment_mode',
    'receipt_url',
    'approved_by_id',
    'type',
    'category',
    'amount',
    'currency',
    'transaction_date',
    'voucher_number',
    'vendor_or_donor',
    'description',
    'recorded_by_id',
    'status',
  ],
  daily_activity_entries: [
    'id',
    'client_entry_id',
    'organization_id',
    'entry_mode',
    'target_id',
    'project_id',
    'activity_id',
    'geo_level',
    'district_id',
    'taluka_id',
    'village_id',
    'activity_date',
    'target_qty',
    'achieved_qty',
    'target_beneficiaries',
    'beneficiaries_count',
    'exceeded_target_warning',
    'remarks',
    'gps_lat',
    'gps_lng',
    'photo_url',
    'submitted_by_id',
    'status',
    'reviewed_by_id',
    'reviewed_at',
    'review_notes',
    'created_at',
  ],
  form_templates: [
    'id',
    'organization_id',
    'project_id',
    'activity_id',
    'title',
    'description',
    'version',
    'is_published',
    'source_type',
    'created_by_id',
    'created_at',
  ],
  form_fields: [
    'id',
    'form_id',
    'field_key',
    'label',
    'field_type',
    'placeholder',
    'help_text',
    'section_title',
    'is_required',
    'order_index',
    'options_json',
  ],
  dashboard_widgets: [
    'id',
    'organization_id',
    'project_id',
    'form_id',
    'title',
    'widget_type',
    'metric_category',
    'metric_field_key',
    'aggregation',
    'group_by_field_key',
    'target_value',
    'sort_order',
  ],
  form_submissions: [
    'id',
    'client_submission_id',
    'organization_id',
    'form_id',
    'project_id',
    'activity_id',
    'village_id',
    'submitted_by_id',
    'reviewed_by_id',
    'bulk_import_job_id',
    'status',
    'data_json',
    'beneficiary_count',
    'gps_lat',
    'gps_lng',
    'collected_at',
    'synced_at',
    'reviewed_at',
    'review_notes',
  ],
  scheduled_reports: [
    'id',
    'organization_id',
    'report_key',
    'report_title',
    'frequency',
    'recipients_json',
    'format',
    'filters_json',
    'is_active',
    'created_by_id',
    'next_run_at',
    'created_at',
  ],
};

const ALLOWED_TABLE_SET = new Set<string>(BACKUP_TABLES);
const MAX_ROWS_PER_CHUNK = 120;
const MAX_CHUNK_BYTES = 550_000; // Keep comfortably under Firestore's 1 MiB document cap
const MAX_CELL_STR_LEN = 32_000;

function sanitizeDocIdPart(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'org';
}

function sanitizeCellValue(val: unknown): string | number | boolean | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'boolean') return val;
  const s = String(val);
  // Drop oversized inline base64 attachments so Firestore documents stay compact
  if (s.startsWith('data:') && s.length > 40_000) return null;
  return s.length > MAX_CELL_STR_LEN ? s.slice(0, MAX_CELL_STR_LEN) : s;
}

function getExistingColumns(db: DatabaseSync, tableName: BackupTableName): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as { name: string }[];
  return new Set(rows.map((r) => r.name));
}

/**
 * Returns true if the specified organization has enabled private Google Drive storage
 * (`storage_mode = 'GOOGLE_DRIVE_ONLY'`), meaning its records must NOT be synced to
 * central Firebase Firestore or Cloud SQL.
 */
export function isOrgPrivateDriveOnly(db: DatabaseSync, orgId: string | null | undefined): boolean {
  if (!orgId) return false;
  const orgCols = getExistingColumns(db, 'organizations');
  if (!orgCols.has('storage_mode')) return false;
  const row = db
    .prepare(`SELECT storage_mode FROM organizations WHERE id = ?`)
    .get(orgId) as { storage_mode?: string } | undefined;
  return String(row?.storage_mode ?? '').toUpperCase() === 'GOOGLE_DRIVE_ONLY';
}

function getPrivateDriveOrgIds(db: DatabaseSync): Set<string> {
  const orgCols = getExistingColumns(db, 'organizations');
  if (!orgCols.has('storage_mode')) return new Set<string>();
  const rows = db
    .prepare(`SELECT id FROM organizations WHERE UPPER(COALESCE(storage_mode, '')) = 'GOOGLE_DRIVE_ONLY'`)
    .all() as { id: string }[];
  return new Set(rows.map((r) => String(r.id)));
}

/**
 * Exports NGO workspace SQLite tables into bounded, Firestore-safe chunks
 * grouped by (ngoId, tableName).
 *
 * By default (`excludePrivateDriveOrgs = true`), any NGO with `storage_mode = 'GOOGLE_DRIVE_ONLY'`
 * is excluded so its operational data is NOT collected in central Firebase / Cloud SQL.
 */
export function exportWorkspaceChunks(
  db: DatabaseSync,
  options: { onlyOrgId?: string; excludePrivateDriveOrgs?: boolean } = {}
): {
  chunks: WorkspaceBackupChunk[];
  totalRows: number;
} {
  const chunks: WorkspaceBackupChunk[] = [];
  let totalRows = 0;

  const onlyOrgId = options.onlyOrgId ?? null;
  const privateOrgIds =
    onlyOrgId || options.excludePrivateDriveOrgs === false
      ? new Set<string>()
      : getPrivateDriveOrgIds(db);

  // Map form_id -> organization_id so form_fields can be grouped by NGO
  const formOrgMap = new Map<string, string>();
  const formOrgRows = db
    .prepare(`SELECT id, organization_id FROM form_templates`)
    .all() as { id: string; organization_id: string }[];
  for (const r of formOrgRows) {
    formOrgMap.set(r.id, r.organization_id);
  }

  for (const tableName of BACKUP_TABLES) {
    const existingCols = getExistingColumns(db, tableName);
    const cols = TABLE_COLUMNS[tableName].filter((c) => existingCols.has(c));
    if (cols.length === 0) continue;

    let querySql = `SELECT ${cols.join(', ')} FROM ${tableName}`;
    if (tableName === 'users') {
      // Only back up NGO-scoped users with real credentials (never export locked: placeholders created by cold sync)
      querySql += ` WHERE organization_id IS NOT NULL AND (password_hash IS NULL OR password_hash NOT LIKE 'locked:%')`;
    }

    const rawRows = db.prepare(querySql).all() as Record<string, unknown>[];
    if (rawRows.length === 0) continue;

    // Group rows by NGO ID
    const byNgo = new Map<string, Record<string, string | number | boolean | null>[]>();
    for (const raw of rawRows) {
      let ngoId = '';
      if (tableName === 'organizations') {
        ngoId = String(raw.id ?? '');
      } else if (tableName === 'form_fields') {
        ngoId = formOrgMap.get(String(raw.form_id ?? '')) ?? '';
      } else {
        ngoId = String(raw.organization_id ?? '');
      }
      if (!ngoId) continue;
      if (onlyOrgId && ngoId !== onlyOrgId) continue;
      if (privateOrgIds.has(ngoId)) continue;

      const cleanRow: Record<string, string | number | boolean | null> = {};
      for (const col of cols) {
        cleanRow[col] = sanitizeCellValue(raw[col]);
      }

      const list = byNgo.get(ngoId) ?? [];
      list.push(cleanRow);
      byNgo.set(ngoId, list);
      totalRows++;
    }

    for (const [ngoId, rows] of byNgo.entries()) {
      const safeNgoId = sanitizeDocIdPart(ngoId);
      let chunkIndex = 0;
      let currentBatch: Record<string, string | number | boolean | null>[] = [];
      let currentBytes = 0;

      const flushBatch = () => {
        if (currentBatch.length === 0 || chunkIndex > 50) return;
        const docId = `${safeNgoId}__${tableName}__${chunkIndex}`.slice(0, 128);
        chunks.push({
          id: docId,
          ngoId: safeNgoId,
          tableName,
          chunkIndex,
          rowCount: currentBatch.length,
          rows: currentBatch,
        });
        chunkIndex++;
        currentBatch = [];
        currentBytes = 0;
      };

      for (const row of rows) {
        const approxBytes = Buffer.byteLength(JSON.stringify(row), 'utf8');
        if (
          currentBatch.length >= MAX_ROWS_PER_CHUNK ||
          (currentBatch.length > 0 && currentBytes + approxBytes > MAX_CHUNK_BYTES)
        ) {
          flushBatch();
        }
        currentBatch.push(row);
        currentBytes += approxBytes;
      }
      flushBatch();
    }
  }

  return { chunks, totalRows };
}

/**
 * Restores Firestore workspace backup chunks back into SQLite in exact foreign-key
 * dependency order. Idempotent and safe against pre-existing records.
 */
export function restoreWorkspaceChunks(
  db: DatabaseSync,
  rawChunks: unknown[]
): {
  restoredRows: number;
  tablesRestored: string[];
} {
  const validChunks: WorkspaceBackupChunk[] = [];
  for (const item of rawChunks.slice(0, 500)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const tableName = String(obj.tableName ?? '');
    if (!ALLOWED_TABLE_SET.has(tableName)) continue;
    if (!Array.isArray(obj.rows) || obj.rows.length === 0) continue;
    validChunks.push({
      id: String(obj.id ?? ''),
      ngoId: String(obj.ngoId ?? ''),
      tableName: tableName as BackupTableName,
      chunkIndex: Number(obj.chunkIndex ?? 0),
      rowCount: obj.rows.length,
      rows: obj.rows.slice(0, 200) as Record<string, string | number | boolean | null>[],
    });
  }

  if (validChunks.length === 0) {
    return { restoredRows: 0, tablesRestored: [] };
  }

  // Sort strictly by BACKUP_TABLES dependency order, then chunkIndex
  const orderIndex = new Map<string, number>(BACKUP_TABLES.map((t, i) => [t, i]));
  validChunks.sort((a, b) => {
    const diff = (orderIndex.get(a.tableName) ?? 99) - (orderIndex.get(b.tableName) ?? 99);
    return diff !== 0 ? diff : a.chunkIndex - b.chunkIndex;
  });

  // Ensure users with reporting_to_id don't trip self-referencing FK during restore
  let restoredRows = 0;
  const touchedTables = new Set<string>();

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN');
  try {
    const colCache = new Map<BackupTableName, Set<string>>();

    for (const chunk of validChunks) {
      const tableName = chunk.tableName;
      let existingCols = colCache.get(tableName);
      if (!existingCols) {
        existingCols = getExistingColumns(db, tableName);
        colCache.set(tableName, existingCols);
      }
      const allowedCols = TABLE_COLUMNS[tableName].filter((c) => existingCols!.has(c));
      if (allowedCols.length === 0) continue;

      const placeholders = allowedCols.map(() => '?').join(', ');
      const insertSql = `INSERT OR IGNORE INTO ${tableName} (${allowedCols.join(', ')}) VALUES (${placeholders})`;
      const insertStmt = db.prepare(insertSql);

      for (const rawRow of chunk.rows) {
        if (!rawRow || typeof rawRow !== 'object') continue;
        const rowId = String(rawRow.id ?? '').trim();
        if (!rowId) continue;

        if (tableName === 'users') {
          const incomingHash = String(rawRow.password_hash ?? '');
          // Never restore a locked placeholder hash over existing credentials
          if (incomingHash.startsWith('locked:')) continue;

          // If a placeholder user with a different ID holds the same email, delete the placeholder so the real user ID & password_hash restore cleanly
          if (typeof rawRow.email === 'string' && rawRow.email.trim()) {
            const emailLower = rawRow.email.trim().toLowerCase();
            const conflict = db
              .prepare(`SELECT id, password_hash FROM users WHERE LOWER(TRIM(email)) = ?`)
              .get(emailLower) as { id: string; password_hash: string } | undefined;
            if (conflict && conflict.id !== rowId) {
              const isPlaceholder = String(conflict.password_hash ?? '').startsWith('locked:');
              if (isPlaceholder) {
                db.prepare(`DELETE FROM users WHERE id = ?`).run(conflict.id);
              } else {
                const hasOwnedForms = db
                  .prepare(`SELECT 1 FROM form_templates WHERE created_by_id = ? LIMIT 1`)
                  .get(conflict.id);
                const hasOwnedTx = db
                  .prepare(`SELECT 1 FROM financial_transactions WHERE recorded_by_id = ? LIMIT 1`)
                  .get(conflict.id);
                if (!hasOwnedForms && !hasOwnedTx) {
                  db.prepare(`DELETE FROM users WHERE id = ?`).run(conflict.id);
                }
              }
            }
          }

          // If the exact same user ID already exists with a locked: placeholder password, upgrade it in place
          const existingSameId = db
            .prepare(`SELECT id, password_hash FROM users WHERE id = ?`)
            .get(rowId) as { id: string; password_hash: string } | undefined;
          if (
            existingSameId &&
            String(existingSameId.password_hash ?? '').startsWith('locked:') &&
            incomingHash
          ) {
            const upd = db
              .prepare(
                `UPDATE users
                 SET email = ?, password_hash = ?, full_name = COALESCE(?, full_name), is_active = COALESCE(?, is_active)
                 WHERE id = ?`
              )
              .run(
                String(rawRow.email ?? '').trim().toLowerCase(),
                incomingHash,
                rawRow.full_name ? String(rawRow.full_name) : null,
                rawRow.is_active !== undefined && rawRow.is_active !== null ? Number(rawRow.is_active) : 1,
                rowId
              );
            if (Number(upd.changes ?? 0) > 0) {
              restoredRows += Number(upd.changes);
              touchedTables.add(tableName);
            }
            continue;
          }
        }

        const values = allowedCols.map((col) => {
          const v = (rawRow as Record<string, unknown>)[col];
          if (v === undefined || v === null) return null;
          if (typeof v === 'boolean') return v ? 1 : 0;
          if (typeof v === 'number') return Number.isFinite(v) ? v : null;
          return String(v);
        });

        const info = insertStmt.run(...values);
        if (Number(info.changes ?? 0) > 0) {
          restoredRows += Number(info.changes);
          touchedTables.add(tableName);
        }
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }

  return {
    restoredRows,
    tablesRestored: Array.from(touchedTables),
  };
}

export interface OrganizationBackupBundle {
  format: 'impactmis-ngo-backup-v1';
  exportedAt: string;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  totalRows: number;
  tableCounts: Record<string, number>;
  chunks: WorkspaceBackupChunk[];
}

/**
 * Exports ONLY a single NGO organization's workspace records for saving to that NGO Admin's
 * personal Google Drive or local backup file.
 */
export function exportOrganizationBackup(
  db: DatabaseSync,
  orgId: string
): OrganizationBackupBundle {
  const org = db
    .prepare(`SELECT id, name, slug FROM organizations WHERE id = ?`)
    .get(orgId) as { id: string; name: string; slug: string } | undefined;

  const { chunks, totalRows } = exportWorkspaceChunks(db, {
    onlyOrgId: orgId,
    excludePrivateDriveOrgs: false,
  });

  const tableCounts: Record<string, number> = {};
  for (const c of chunks) {
    tableCounts[c.tableName] = (tableCounts[c.tableName] ?? 0) + c.rowCount;
  }

  return {
    format: 'impactmis-ngo-backup-v1',
    exportedAt: new Date().toISOString(),
    organizationId: orgId,
    organizationName: org?.name ?? 'NGO Workspace',
    organizationSlug: org?.slug ?? sanitizeDocIdPart(orgId),
    totalRows,
    tableCounts,
    chunks,
  };
}

/**
 * Restores a single-NGO backup strictly scoped to `orgId`.
 * Any rows belonging to another organization are stripped and ignored to prevent cross-tenant writes.
 */
export function restoreOrganizationBackup(
  db: DatabaseSync,
  orgId: string,
  rawChunks: unknown[]
): {
  restoredRows: number;
  tablesRestored: string[];
  rejectedCrossTenantRows: number;
} {
  let rejectedCrossTenantRows = 0;

  // Collect allowed form_ids owned by this org from existing DB + incoming form_templates chunks
  const allowedFormIds = new Set<string>(
    (
      db
        .prepare(`SELECT id FROM form_templates WHERE organization_id = ?`)
        .all(orgId) as { id: string }[]
    ).map((r) => String(r.id))
  );

  for (const item of rawChunks) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (String(obj.tableName ?? '') !== 'form_templates' || !Array.isArray(obj.rows)) continue;
    for (const r of obj.rows) {
      if (
        r &&
        typeof r === 'object' &&
        String((r as Record<string, unknown>).organization_id ?? '') === orgId &&
        (r as Record<string, unknown>).id
      ) {
        allowedFormIds.add(String((r as Record<string, unknown>).id));
      }
    }
  }

  const scopedChunks: WorkspaceBackupChunk[] = [];
  for (const item of rawChunks.slice(0, 500)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const tableName = String(obj.tableName ?? '');
    if (!ALLOWED_TABLE_SET.has(tableName) || !Array.isArray(obj.rows)) continue;

    const filteredRows: Record<string, string | number | boolean | null>[] = [];
    for (const rawRow of obj.rows) {
      if (!rawRow || typeof rawRow !== 'object') continue;
      const rec = rawRow as Record<string, string | number | boolean | null>;
      let belongsToOrg = false;
      if (tableName === 'organizations') {
        belongsToOrg = String(rec.id ?? '') === orgId;
      } else if (tableName === 'form_fields') {
        belongsToOrg = allowedFormIds.has(String(rec.form_id ?? ''));
      } else {
        belongsToOrg = String(rec.organization_id ?? '') === orgId;
      }
      if (belongsToOrg) {
        filteredRows.push(rec);
      } else {
        rejectedCrossTenantRows++;
      }
    }

    if (filteredRows.length > 0) {
      scopedChunks.push({
        id: String(obj.id ?? ''),
        ngoId: sanitizeDocIdPart(orgId),
        tableName: tableName as BackupTableName,
        chunkIndex: Number(obj.chunkIndex ?? 0),
        rowCount: filteredRows.length,
        rows: filteredRows,
      });
    }
  }

  const result = restoreWorkspaceChunks(db, scopedChunks);
  return {
    ...result,
    rejectedCrossTenantRows,
  };
}


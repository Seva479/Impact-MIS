import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Router } from 'express';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { AuthedRequest } from './auth.ts';
import { assertStaffAreaAccess, db, getUserScopeFilter, uid } from './db.ts';
import { isOrgPrivateDriveOnly } from './cloudBackup.ts';
import {
  buildCustomFormAutoAnalytics,
  buildFieldActivityFormSchema,
  computeGrantMetrics,
  validateDailyActivityEntry,
  type FundType,
  type GeoLevel,
} from '../src/utils/dynamicEngine.ts';
import { FINANCE_ROLES, LEADERSHIP_ROLES, type FormField, type SystemRole } from '../src/types/mis.ts';
import {
  UC_CATEGORIES,
  classifyUcCategory,
  type UcCategoryKey,
} from '../src/utils/ucExcelGenerator.ts';
import {
  formatIsoToQueryDDMMYYYY,
  validateGrantPeriodRange,
} from '../src/utils/ucPeriodFilter.ts';
import {
  deleteFinanceEntriesFromPg,
  deleteFinanceEntryFromPg,
  deleteUcBudgetHeadFromPg,
  upsertFinanceEntryToPg,
  upsertUcBudgetHeadToPg,
} from '../src/db/cloudStore.ts';

const VALID_UC_CATEGORY_KEYS = new Set<UcCategoryKey>(UC_CATEGORIES.map((c) => c.key));

function resolveEntryType(raw: unknown): 'EXPENDITURE' | 'FUND_GRANT' | 'INCOME' {
  const s = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
  if (s === 'INCOME' || s === 'DONATION' || s === 'INTEREST') return 'INCOME';
  if (s === 'FUND_GRANT' || s === 'GRANT' || s === 'GRANT_RECEIPT') return 'FUND_GRANT';
  return 'EXPENDITURE';
}

function resolveUcCategory(
  raw: unknown,
  budgetHead: string,
  savedHeadMap?: Map<string, UcCategoryKey>
): UcCategoryKey {
  const upper = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_') as UcCategoryKey;
  if (VALID_UC_CATEGORY_KEYS.has(upper)) {
    return upper;
  }
  const matchedSaved = savedHeadMap?.get(budgetHead.trim().toLowerCase());
  if (matchedSaved && VALID_UC_CATEGORY_KEYS.has(matchedSaved)) {
    return matchedSaved;
  }
  return classifyUcCategory(budgetHead);
}

const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

function detectAttachmentExt(
  buf: Buffer,
  allowed: ('png' | 'jpg' | 'webp' | 'pdf')[]
): 'png' | 'jpg' | 'webp' | 'pdf' | null {
  if (buf.length < 12) return null;
  if (
    allowed.includes('png') &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'png';
  }
  if (allowed.includes('jpg') && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg';
  }
  if (
    allowed.includes('webp') &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  if (allowed.includes('pdf') && buf.subarray(0, 4).toString('ascii') === '%PDF') {
    return 'pdf';
  }
  return null;
}

function saveValidatedAttachment(
  rawData: string,
  prefix: string,
  allowed: ('png' | 'jpg' | 'webp' | 'pdf')[]
): string {
  const cleaned = rawData.includes(',') ? rawData.split(',')[1] : rawData;
  const buf = Buffer.from(cleaned.trim(), 'base64');
  if (buf.length === 0 || buf.length > MAX_UPLOAD_BYTES) {
    throw new Error('Attachment must be non-empty and under 2 MB.');
  }
  const ext = detectAttachmentExt(buf, allowed);
  if (!ext) {
    throw new Error(`Unsupported file format. Allowed: ${allowed.join(', ').toUpperCase()}.`);
  }
  const fileName = `${prefix}_${crypto.randomUUID().slice(0, 12)}.${ext}`;
  const targetPath = path.resolve(UPLOADS_DIR, fileName);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    throw new Error('Invalid upload path.');
  }
  fs.writeFileSync(targetPath, buf);
  return `/api/uploads/${fileName}`;
}

function computeNextRunIso(frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY'): string {
  const d = new Date();
  if (frequency === 'DAILY') d.setUTCDate(d.getUTCDate() + 1);
  else if (frequency === 'WEEKLY') d.setUTCDate(d.getUTCDate() + 7);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCHours(8, 0, 0, 0);
  return d.toISOString();
}

export function registerDynamicModuleRoutes(
  apiRouter: Router,
  middlewares: {
    requireAuth: (req: AuthedRequest, res: any, next: any) => void;
    requireRole: (roles: SystemRole[]) => (req: AuthedRequest, res: any, next: any) => void;
    requireFinanceAccess: (req: AuthedRequest, res: any, next: any) => void;
  }
) {
  const { requireAuth, requireRole, requireFinanceAccess } = middlewares;

  // =========================================================================
  // MODULE 1: AUTO-GENERATED DEFAULT FIELD ACTIVITY FORM + DAILY ENTRIES
  // =========================================================================

  apiRouter.get('/default-forms/field-activity', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId;
    if (!orgId) {
      res.status(400).json({ error: 'Organization context required' });
      return;
    }

    const scope = getUserScopeFilter(user);

    const rawProjects = db
      .prepare(`SELECT * FROM projects WHERE organization_id = ? ORDER BY name`)
      .all(orgId) as Record<string, unknown>[];
    const projects = rawProjects
      .filter((p) => scope.unrestricted || scope.projectIds.includes(String(p.id)))
      .map((p) => ({
        id: String(p.id),
        organizationId: String(p.organization_id),
        code: String(p.code),
        name: String(p.name),
        description: p.description ? String(p.description) : null,
        sector: p.sector ? String(p.sector) : null,
        donorName: p.donor_name ? String(p.donor_name) : null,
        startDate: String(p.start_date),
        endDate: p.end_date ? String(p.end_date) : null,
        totalBudget: Number(p.total_budget ?? 0),
        currency: String(p.currency ?? 'INR'),
        status: String(p.status) as any,
        managerId: p.manager_id ? String(p.manager_id) : null,
      }));
    const allowedProjectSet = new Set(projects.map((p) => p.id));

    const rawActivities = db
      .prepare(`SELECT * FROM activities WHERE organization_id = ? ORDER BY name`)
      .all(orgId) as Record<string, unknown>[];
    const activities = rawActivities
      .filter((a) => scope.unrestricted || allowedProjectSet.has(String(a.project_id)))
      .map((a) => ({
        id: String(a.id),
        organizationId: String(a.organization_id),
        projectId: String(a.project_id),
        code: a.code ? String(a.code) : null,
        name: String(a.name),
        unit: String(a.unit ?? 'Count'),
        category: String(a.category ?? 'OUTPUT') as any,
      }));

    const rawVillages = db
      .prepare(
        `SELECT v.*, t.name AS taluka_name, d.name AS district_name
         FROM villages v
         JOIN talukas t ON t.id = v.taluka_id
         JOIN districts d ON d.id = v.district_id
         WHERE v.organization_id = ?
         ORDER BY d.name, t.name, v.name`
      )
      .all(orgId) as Record<string, unknown>[];

    const villages = rawVillages
      .filter((v) => scope.unrestricted || scope.villageIds.includes(String(v.id)))
      .map((v) => ({
        id: String(v.id),
        organizationId: String(v.organization_id),
        districtId: String(v.district_id),
        talukaId: String(v.taluka_id),
        districtName: String(v.district_name),
        talukaName: String(v.taluka_name),
        name: String(v.name),
        latitude: v.latitude !== null ? Number(v.latitude) : null,
        longitude: v.longitude !== null ? Number(v.longitude) : null,
        population: v.population !== null ? Number(v.population) : null,
        totalHouseholds: v.total_households !== null ? Number(v.total_households) : null,
      }));

    const allowedVillageSet = new Set(villages.map((v) => v.id));
    const allowedTalukaSet = new Set(villages.map((v) => v.talukaId));
    const allowedDistrictSet = new Set(villages.map((v) => v.districtId));

    const talukas = (
      db
        .prepare(`SELECT * FROM talukas WHERE organization_id = ? ORDER BY name`)
        .all(orgId) as Record<string, unknown>[]
    )
      .filter((t) => scope.unrestricted || allowedTalukaSet.has(String(t.id)))
      .map((t) => ({
        id: String(t.id),
        organizationId: String(t.organization_id),
        districtId: String(t.district_id),
        name: String(t.name),
      }));

    const districts = (
      db
        .prepare(`SELECT * FROM districts WHERE organization_id = ? ORDER BY name`)
        .all(orgId) as Record<string, unknown>[]
    )
      .filter((d) => scope.unrestricted || allowedDistrictSet.has(String(d.id)))
      .map((d) => ({
        id: String(d.id),
        organizationId: String(d.organization_id),
        name: String(d.name),
        state: d.state ? String(d.state) : null,
      }));

    const cumulativeRows = db
      .prepare(
        `SELECT target_id,
                COALESCE(SUM(achieved_qty), 0) AS achieved_sum,
                COALESCE(SUM(beneficiaries_count), 0) AS ben_sum
         FROM daily_activity_entries
         WHERE organization_id = ? AND status != 'REJECTED'
         GROUP BY target_id`
      )
      .all(orgId) as { target_id: string; achieved_sum: number; ben_sum: number }[];
    const cumMap = new Map(
      cumulativeRows.map((r) => [
        r.target_id,
        { achieved: Number(r.achieved_sum), ben: Number(r.ben_sum) },
      ])
    );

    const rawTargets = db
      .prepare(
        `SELECT t.*, p.name AS project_name, a.name AS activity_name, v.name AS village_name
         FROM targets t
         JOIN projects p ON p.id = t.project_id
         LEFT JOIN activities a ON a.id = t.activity_id
         LEFT JOIN villages v ON v.id = t.village_id
         WHERE t.organization_id = ?
         ORDER BY t.period_start DESC, t.title ASC`
      )
      .all(orgId) as Record<string, unknown>[];

    const targets = rawTargets
      .filter((t) => {
        if (scope.unrestricted) return true;
        if (!allowedProjectSet.has(String(t.project_id))) return false;
        if (t.village_id && !allowedVillageSet.has(String(t.village_id))) return false;
        return true;
      })
      .map((t) => {
        const cum = cumMap.get(String(t.id)) ?? { achieved: 0, ben: 0 };
        return {
          id: String(t.id),
          organizationId: String(t.organization_id),
          projectId: String(t.project_id),
          projectName: String(t.project_name),
          activityId: t.activity_id ? String(t.activity_id) : null,
          activityName: t.activity_name ? String(t.activity_name) : null,
          villageId: t.village_id ? String(t.village_id) : null,
          villageName: t.village_name ? String(t.village_name) : null,
          geoLevel: (t.geo_level ? String(t.geo_level) : 'VILLAGE') as GeoLevel,
          level: String(t.level) as any,
          title: String(t.title),
          unit: String(t.unit),
          targetQuantity: Number(t.target_quantity ?? 0),
          targetBeneficiaries: Number(t.target_beneficiaries ?? 0),
          periodStart: String(t.period_start),
          periodEnd: String(t.period_end),
          cumulativeAchieved: cum.achieved,
          cumulativeBeneficiaries: cum.ben,
        };
      });

    const existingKeys = (
      db
        .prepare(
          `SELECT target_id, village_id, activity_date
           FROM daily_activity_entries
           WHERE organization_id = ? AND status != 'REJECTED'`
        )
        .all(orgId) as { target_id: string; village_id: string | null; activity_date: string }[]
    ).map((r) => ({
      targetId: r.target_id,
      villageId: r.village_id,
      activityDate: r.activity_date,
    }));

    const schema = buildFieldActivityFormSchema({
      targets,
      projects,
      activities,
      districts,
      talukas,
      villages,
    });

    res.json({
      schema,
      existingKeys,
      unrestricted: scope.unrestricted,
    });
  });

  apiRouter.get('/daily-activities', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId;
    if (!orgId) {
      res.json({ entries: [] });
      return;
    }

    const scope = getUserScopeFilter(user);
    const projectId = String(req.query.projectId ?? 'ALL');
    const targetId = String(req.query.targetId ?? 'ALL');
    const villageId = String(req.query.villageId ?? 'ALL');
    const startDate = String(req.query.startDate ?? '');
    const endDate = String(req.query.endDate ?? '');

    const rows = db
      .prepare(
        `SELECT e.*,
                t.title AS target_title, t.unit AS target_unit,
                p.code AS project_code, p.name AS project_name,
                a.name AS activity_name,
                d.name AS district_name, tk.name AS taluka_name, v.name AS village_name,
                u.full_name AS submitted_by_name
         FROM daily_activity_entries e
         JOIN targets t ON t.id = e.target_id
         JOIN projects p ON p.id = e.project_id
         LEFT JOIN activities a ON a.id = e.activity_id
         LEFT JOIN districts d ON d.id = e.district_id
         LEFT JOIN talukas tk ON tk.id = e.taluka_id
         LEFT JOIN villages v ON v.id = e.village_id
         JOIN users u ON u.id = e.submitted_by_id
         WHERE e.organization_id = ?
         ORDER BY e.activity_date DESC, e.created_at DESC`
      )
      .all(orgId) as Record<string, unknown>[];

    const filtered = rows
      .filter((r) => {
        if (!scope.unrestricted) {
          if (!scope.projectIds.includes(String(r.project_id))) return false;
          if (r.village_id && !scope.villageIds.includes(String(r.village_id))) return false;
        }
        if (projectId !== 'ALL' && String(r.project_id) !== projectId) return false;
        if (targetId !== 'ALL' && String(r.target_id) !== targetId) return false;
        if (villageId !== 'ALL' && String(r.village_id ?? '') !== villageId) return false;
        if (startDate && String(r.activity_date) < startDate) return false;
        if (endDate && String(r.activity_date) > endDate) return false;
        return true;
      })
      .map((r) => ({
        id: String(r.id),
        clientEntryId: r.client_entry_id ? String(r.client_entry_id) : null,
        organizationId: String(r.organization_id),
        entryMode: String(r.entry_mode) as 'DAILY' | 'ACTIVITY',
        targetId: String(r.target_id),
        targetTitle: String(r.target_title),
        targetUnit: String(r.target_unit ?? 'Units'),
        projectId: String(r.project_id),
        projectName: `${r.project_code} — ${r.project_name}`,
        activityId: r.activity_id ? String(r.activity_id) : null,
        activityName: r.activity_name ? String(r.activity_name) : null,
        geoLevel: String(r.geo_level ?? 'VILLAGE') as GeoLevel,
        districtId: r.district_id ? String(r.district_id) : null,
        districtName: r.district_name ? String(r.district_name) : null,
        talukaId: r.taluka_id ? String(r.taluka_id) : null,
        talukaName: r.taluka_name ? String(r.taluka_name) : null,
        villageId: r.village_id ? String(r.village_id) : null,
        villageName: r.village_name ? String(r.village_name) : null,
        activityDate: String(r.activity_date),
        targetQty: Number(r.target_qty ?? 0),
        achievedQty: Number(r.achieved_qty ?? 0),
        targetBeneficiaries: Number(r.target_beneficiaries ?? 0),
        beneficiariesCount: Number(r.beneficiaries_count ?? 0),
        exceededTargetWarning: Boolean(r.exceeded_target_warning),
        remarks: r.remarks ? String(r.remarks) : null,
        gpsLat: r.gps_lat !== null ? Number(r.gps_lat) : null,
        gpsLng: r.gps_lng !== null ? Number(r.gps_lng) : null,
        photoUrl: r.photo_url ? String(r.photo_url) : null,
        submittedById: String(r.submitted_by_id),
        submittedByName: String(r.submitted_by_name),
        status: String(r.status) as 'SUBMITTED' | 'APPROVED' | 'REJECTED',
        createdAt: String(r.created_at),
      }));

    res.json({ entries: filtered });
  });

  function insertDailyActivityForUser(
    user: NonNullable<AuthedRequest['authUser']>,
    body: Record<string, unknown>,
    opts?: { skipDuplicateReject?: boolean }
  ): {
    status: number;
    id?: string;
    skipped?: boolean;
    warnings?: string[];
    error?: string;
    isDuplicate?: boolean;
  } {
    const orgId = user.organizationId!;
    const clientEntryId = body.clientEntryId ? String(body.clientEntryId).trim() : null;
    if (clientEntryId) {
      const dupClient = db
        .prepare(`SELECT id FROM daily_activity_entries WHERE organization_id = ? AND client_entry_id = ?`)
        .get(orgId, clientEntryId) as { id: string } | undefined;
      if (dupClient) return { status: 200, id: dupClient.id, skipped: true };
    }

    const entryMode = body.entryMode === 'ACTIVITY' ? 'ACTIVITY' : 'DAILY';
    const targetId = String(body.targetId ?? '').trim();
    const activityDate = String(body.activityDate ?? '').trim();
    const achievedQty = Number(body.achievedQty ?? 0);
    const beneficiariesCount = Number(body.beneficiariesCount ?? 0);
    const geoLevel = ['VILLAGE', 'TALUKA', 'DISTRICT', 'STATE'].includes(String(body.geoLevel ?? ''))
      ? String(body.geoLevel)
      : 'VILLAGE';
    const villageId = body.villageId ? String(body.villageId).trim() : null;
    const talukaId = body.talukaId ? String(body.talukaId).trim() : null;
    const districtId = body.districtId ? String(body.districtId).trim() : null;
    const remarks = body.remarks ? String(body.remarks).trim().slice(0, 1200) : null;
    const allowDuplicate = Boolean(body.allowDuplicate);

    const targetRow = db
      .prepare(`SELECT * FROM targets WHERE id = ? AND organization_id = ?`)
      .get(targetId, orgId) as Record<string, unknown> | undefined;

    if (!targetRow) {
      return { status: 404, error: 'Selected indicator / target not found in your organization.' };
    }

    const projectId = String(targetRow.project_id);
    if (!assertStaffAreaAccess(user, projectId, villageId)) {
      return {
        status: 403,
        error: 'Forbidden: You can only submit data for your assigned projects and villages.',
      };
    }

    const rawActivityId = body.activityId
      ? String(body.activityId).trim()
      : targetRow.activity_id
        ? String(targetRow.activity_id)
        : null;
    const activityId =
      rawActivityId &&
      db.prepare(`SELECT id FROM activities WHERE id = ? AND organization_id = ?`).get(rawActivityId, orgId)
        ? rawActivityId
        : null;

    // Resolve district/taluka from village if village provided; otherwise verify provided IDs exist
    let resolvedDistrictId =
      districtId && db.prepare(`SELECT id FROM districts WHERE id = ? AND organization_id = ?`).get(districtId, orgId)
        ? districtId
        : null;
    let resolvedTalukaId =
      talukaId && db.prepare(`SELECT id FROM talukas WHERE id = ? AND organization_id = ?`).get(talukaId, orgId)
        ? talukaId
        : null;
    if (villageId) {
      const vRow = db
        .prepare(`SELECT district_id, taluka_id FROM villages WHERE id = ? AND organization_id = ?`)
        .get(villageId, orgId) as { district_id: string; taluka_id: string } | undefined;
      if (!vRow) return { status: 400, error: 'Invalid village selected.' };
      resolvedDistrictId = vRow.district_id;
      resolvedTalukaId = vRow.taluka_id;
    }

    const prior = db
      .prepare(
        `SELECT COALESCE(SUM(achieved_qty), 0) AS qty, COALESCE(SUM(beneficiaries_count), 0) AS ben
         FROM daily_activity_entries
         WHERE organization_id = ? AND target_id = ? AND status != 'REJECTED'`
      )
      .get(orgId, targetId) as { qty: number; ben: number };

    const existingDup = db
      .prepare(
        `SELECT id FROM daily_activity_entries
         WHERE organization_id = ? AND target_id = ? AND COALESCE(village_id, '') = COALESCE(?, '') AND activity_date = ? AND status != 'REJECTED'`
      )
      .get(orgId, targetId, villageId ?? '', activityDate) as { id: string } | undefined;

    const validation = validateDailyActivityEntry({
      targetId,
      villageId,
      activityDate,
      achievedQty,
      beneficiariesCount,
      targetQuantity: Number(targetRow.target_quantity ?? 0),
      targetBeneficiaries: Number(targetRow.target_beneficiaries ?? 0),
      priorAchievedQty: Number(prior.qty ?? 0),
      priorBeneficiaries: Number(prior.ben ?? 0),
      existingKeys: existingDup ? [{ targetId, villageId, activityDate }] : [],
    });

    if (!validation.valid) {
      return { status: 400, error: validation.errors.join(' ') };
    }

    if (validation.isDuplicate && !allowDuplicate && !opts?.skipDuplicateReject) {
      return {
        status: 409,
        isDuplicate: true,
        error:
          'Duplicate entry detected for the same Indicator, Village, and Date. Review existing records or confirm if you want to submit an additional entry.',
      };
    }

    let photoUrl: string | null = null;
    if (body.photoBase64 && typeof body.photoBase64 === 'string') {
      try {
        photoUrl = saveValidatedAttachment(body.photoBase64, 'field_photo', ['png', 'jpg', 'webp']);
      } catch (err) {
        return {
          status: 400,
          error: err instanceof Error ? err.message : 'Invalid field photo attachment',
        };
      }
    }

    const id = uid('dae');
    const now = new Date().toISOString();
    const gpsLat = body.gpsLat !== null && body.gpsLat !== undefined && body.gpsLat !== '' ? Number(body.gpsLat) : null;
    const gpsLng = body.gpsLng !== null && body.gpsLng !== undefined && body.gpsLng !== '' ? Number(body.gpsLng) : null;

    db.prepare(
      `INSERT INTO daily_activity_entries (
         id, client_entry_id, organization_id, entry_mode, target_id, project_id, activity_id,
         geo_level, district_id, taluka_id, village_id, activity_date,
         target_qty, achieved_qty, target_beneficiaries, beneficiaries_count,
         exceeded_target_warning, remarks, gps_lat, gps_lng, photo_url,
         submitted_by_id, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUBMITTED', ?)`
    ).run(
      id,
      clientEntryId,
      orgId,
      entryMode,
      targetId,
      projectId,
      activityId,
      geoLevel,
      resolvedDistrictId,
      resolvedTalukaId,
      villageId,
      activityDate,
      Number(targetRow.target_quantity ?? 0),
      achievedQty,
      Number(targetRow.target_beneficiaries ?? 0),
      Math.round(beneficiariesCount),
      validation.exceedsTargetQty || validation.exceedsTargetBeneficiaries ? 1 : 0,
      remarks,
      Number.isFinite(gpsLat) ? gpsLat : null,
      Number.isFinite(gpsLng) ? gpsLng : null,
      photoUrl,
      user.id,
      now
    );

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'DAILY_ACTIVITY_SUBMITTED', 'DailyActivityEntry', ?, ?, ?)`
    ).run(
      uid('aud'),
      orgId,
      user.id,
      id,
      JSON.stringify({
        entryMode,
        targetId,
        villageId,
        activityDate,
        achievedQty,
        beneficiariesCount,
        exceededTargetWarning: validation.exceedsTargetQty,
      }),
      now
    );

    return {
      status: 201,
      id,
      warnings: validation.warnings,
    };
  }

  apiRouter.post('/daily-activities', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (!user.organizationId) {
      res.status(400).json({ error: 'Organization context required' });
      return;
    }
    const result = insertDailyActivityForUser(user, (req.body ?? {}) as Record<string, unknown>);
    if (result.error) {
      res.status(result.status).json({ error: result.error, isDuplicate: result.isDuplicate });
      return;
    }
    res.status(result.status).json({ id: result.id, warnings: result.warnings ?? [] });
  });

  apiRouter.post('/daily-activities/sync', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (!user.organizationId) {
      res.status(400).json({ error: 'Organization context required' });
      return;
    }
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
    const syncedIds: string[] = [];
    const skippedIds: string[] = [];
    const errors: { clientEntryId: string; message: string }[] = [];

    for (const raw of entries) {
      const clientEntryId = String(raw?.clientEntryId ?? '');
      const result = insertDailyActivityForUser(user, raw as Record<string, unknown>, {
        skipDuplicateReject: true,
      });
      if (result.error) {
        errors.push({ clientEntryId, message: result.error });
      } else if (result.skipped) {
        skippedIds.push(clientEntryId);
      } else {
        syncedIds.push(clientEntryId);
      }
    }

    res.json({ syncedIds, skippedIds, errors });
  });

  apiRouter.post('/daily-activities/bulk-import', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId;
    if (!orgId) {
      res.status(400).json({ error: 'Organization context required' });
      return;
    }

    const rawRows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (rawRows.length === 0) {
      res.status(400).json({ error: 'No field activity rows provided for import.' });
      return;
    }
    if (rawRows.length > 1000) {
      res.status(400).json({ error: 'Maximum 1,000 field activity rows allowed per Excel upload.' });
      return;
    }

    const importedIds: string[] = [];
    const failedRows: {
      rowNumber: number;
      status: 'FAILED';
      reason: string;
      rawData?: Record<string, unknown>;
    }[] = [];
    const duplicateRows: {
      rowNumber: number;
      status: 'DUPLICATE';
      reason: string;
      rawData?: Record<string, unknown>;
    }[] = [];

    for (let i = 0; i < rawRows.length; i++) {
      const item = (rawRows[i] ?? {}) as Record<string, unknown>;
      const rowNumber = Number(item.rowNumber) || i + 2;
      const rawData =
        item.rawData && typeof item.rawData === 'object'
          ? (item.rawData as Record<string, unknown>)
          : undefined;

      // Defensive resolution by title/name if IDs were omitted by API caller
      let targetId = String(item.targetId ?? '').trim();
      if (!targetId && item.targetTitle) {
        const matchedTgt = db
          .prepare(
            `SELECT id FROM targets WHERE organization_id = ? AND LOWER(TRIM(title)) = LOWER(TRIM(?)) LIMIT 1`
          )
          .get(orgId, String(item.targetTitle)) as { id: string } | undefined;
        if (matchedTgt) targetId = matchedTgt.id;
      }

      let villageId = item.villageId ? String(item.villageId).trim() : null;
      if (!villageId && item.villageName) {
        const matchedVil = db
          .prepare(
            `SELECT id FROM villages WHERE organization_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1`
          )
          .get(orgId, String(item.villageName)) as { id: string } | undefined;
        if (matchedVil) villageId = matchedVil.id;
      }

      const result = insertDailyActivityForUser(
        user,
        {
          clientEntryId: item.clientEntryId ?? null,
          entryMode: item.entryMode === 'ACTIVITY' ? 'ACTIVITY' : 'DAILY',
          targetId,
          projectId: item.projectId ?? null,
          activityId: item.activityId ?? null,
          geoLevel: item.geoLevel ?? 'VILLAGE',
          districtId: item.districtId ?? null,
          talukaId: item.talukaId ?? null,
          villageId,
          activityDate: String(item.activityDate ?? '').trim(),
          achievedQty: Number(item.achievedQty ?? 0),
          beneficiariesCount: Number(item.beneficiariesCount ?? 0),
          remarks: item.remarks ?? '',
          gpsLat: item.gpsLat ?? null,
          gpsLng: item.gpsLng ?? null,
          allowDuplicate: false,
        },
        { skipDuplicateReject: false }
      );

      if (result.isDuplicate || result.skipped) {
        duplicateRows.push({
          rowNumber,
          status: 'DUPLICATE',
          reason:
            result.error ||
            'Duplicate entry detected for the same Indicator, Village, and Date.',
          rawData,
        });
      } else if (result.error) {
        failedRows.push({
          rowNumber,
          status: 'FAILED',
          reason: result.error,
          rawData,
        });
      } else if (result.id) {
        importedIds.push(result.id);
      }
    }

    if (importedIds.length > 0) {
      db.prepare(
        `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
         VALUES (?, ?, ?, 'DAILY_ACTIVITY_BULK_IMPORTED', 'DailyActivityEntry', ?, ?, ?)`
      ).run(
        uid('aud'),
        orgId,
        user.id,
        importedIds[0],
        JSON.stringify({
          totalUploaded: rawRows.length,
          importedCount: importedIds.length,
          failedCount: failedRows.length,
          duplicateCount: duplicateRows.length,
        }),
        new Date().toISOString()
      );
    }

    res.json({
      ok: true,
      totalUploaded: rawRows.length,
      importedCount: importedIds.length,
      failedCount: failedRows.length,
      duplicateCount: duplicateRows.length,
      importedIds,
      failedRows,
      duplicateRows,
    });
  });

  // =========================================================================
  // MODULE 2: GRANTS MASTER CONFIG + AUTO-DEFAULT EXPENDITURE ENTRY FORM
  // =========================================================================

  function loadEnrichedGrants(orgId: string) {
    const rows = db
      .prepare(
        `SELECT g.*,
                p.code AS project_code, p.name AS project_name,
                d.name AS district_name, v.name AS village_name,
                COALESCE((
                  SELECT SUM(f.amount)
                  FROM financial_transactions f
                  WHERE f.organization_id = g.organization_id
                    AND f.grant_id = g.id
                    AND f.type = 'EXPENDITURE'
                    AND f.status != 'REJECTED'
                ), 0) AS utilized_amount
         FROM grants g
         JOIN projects p ON p.id = g.project_id
         LEFT JOIN districts d ON d.id = g.district_id
         LEFT JOIN villages v ON v.id = g.village_id
         WHERE g.organization_id = ?
         ORDER BY g.created_at DESC`
      )
      .all(orgId) as Record<string, unknown>[];

    const grantInputs = rows.map((r) => ({
      id: String(r.id),
      organizationId: String(r.organization_id),
      name: String(r.name),
      donorName: String(r.donor_name),
      budgetHead: String(r.budget_head),
      fundType: (String(r.fund_type) === 'UNRESTRICTED' ? 'UNRESTRICTED' : 'RESTRICTED') as FundType,
      sanctionedAmount: Number(r.sanctioned_amount ?? 0),
      utilizedAmount: Number(r.utilized_amount ?? 0),
      periodStart: String(r.period_start),
      periodEnd: String(r.period_end),
      projectId: String(r.project_id),
      projectName: `${r.project_code} — ${r.project_name}`,
      districtId: r.district_id ? String(r.district_id) : null,
      districtName: r.district_name ? String(r.district_name) : null,
      villageId: r.village_id ? String(r.village_id) : null,
      villageName: r.village_name ? String(r.village_name) : null,
      status: (String(r.status) === 'CLOSED' ? 'CLOSED' : 'ACTIVE') as 'ACTIVE' | 'CLOSED',
      createdAt: String(r.created_at),
    }));

    const summary = computeGrantMetrics(grantInputs);
    const enriched = grantInputs.map((g, idx) => ({
      ...g,
      balanceAmount: summary.perGrant[idx].balanceAmount,
      burnRatePct: summary.perGrant[idx].burnRatePct,
    }));

    return { grants: enriched, summary };
  }

  apiRouter.get('/grants', requireFinanceAccess, (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    res.json(loadEnrichedGrants(orgId));
  });

  apiRouter.post('/grants', requireFinanceAccess, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const b = req.body ?? {};

    const name = String(b.name ?? '').trim();
    const donorName = String(b.donorName ?? '').trim();
    const budgetHead = String(b.budgetHead ?? '').trim();
    const fundType = b.fundType === 'UNRESTRICTED' ? 'UNRESTRICTED' : 'RESTRICTED';
    const sanctionedAmount = Number(b.sanctionedAmount ?? 0);
    const periodStart = String(b.periodStart ?? '').trim();
    const periodEnd = String(b.periodEnd ?? '').trim();
    const projectId = String(b.projectId ?? '').trim();
    const districtId = b.districtId ? String(b.districtId).trim() : null;
    const villageId = b.villageId ? String(b.villageId).trim() : null;

    if (!name || !donorName || !budgetHead || !(sanctionedAmount > 0) || !projectId) {
      res.status(400).json({
        error: 'Grant name, donor, budget head, project, and positive sanctioned amount are required.',
      });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd) || periodEnd < periodStart) {
      res.status(400).json({ error: 'Valid Period Start and Period End dates (End >= Start) are required.' });
      return;
    }
    if (!db.prepare(`SELECT id FROM projects WHERE id = ? AND organization_id = ?`).get(projectId, orgId)) {
      res.status(404).json({ error: 'Selected project not found.' });
      return;
    }

    const validDistrictId =
      districtId &&
      db.prepare(`SELECT id FROM districts WHERE id = ? AND organization_id = ?`).get(districtId, orgId)
        ? districtId
        : null;
    const validVillageId =
      villageId &&
      db.prepare(`SELECT id FROM villages WHERE id = ? AND organization_id = ?`).get(villageId, orgId)
        ? villageId
        : null;

    const id = uid('grt');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO grants (id, organization_id, name, donor_name, budget_head, fund_type, sanctioned_amount, period_start, period_end, project_id, district_id, village_id, status, created_by_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`
    ).run(
      id,
      orgId,
      name,
      donorName,
      budgetHead,
      fundType,
      sanctionedAmount,
      periodStart,
      periodEnd,
      projectId,
      validDistrictId,
      validVillageId,
      user.id,
      now
    );

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'GRANT_CREATED', 'Grant', ?, ?, ?)`
    ).run(uid('aud'), orgId, user.id, id, JSON.stringify({ name, donorName, sanctionedAmount, fundType }), now);

    res.status(201).json({ id });
  });

  apiRouter.patch('/grants/:id', requireFinanceAccess, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const { id } = req.params;
    const existing = db
      .prepare(`SELECT * FROM grants WHERE id = ? AND organization_id = ?`)
      .get(id, orgId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Grant not found' });
      return;
    }

    const b = req.body ?? {};
    const name = String(b.name ?? existing.name).trim();
    const donorName = String(b.donorName ?? existing.donor_name).trim();
    const budgetHead = String(b.budgetHead ?? existing.budget_head).trim();
    const fundType = b.fundType === 'UNRESTRICTED' ? 'UNRESTRICTED' : 'RESTRICTED';
    const sanctionedAmount = Number(b.sanctionedAmount ?? existing.sanctioned_amount);
    const periodStart = String(b.periodStart ?? existing.period_start);
    const periodEnd = String(b.periodEnd ?? existing.period_end);
    const projectId = String(b.projectId ?? existing.project_id);
    const districtId: string | null =
      b.districtId !== undefined
        ? b.districtId
          ? String(b.districtId)
          : null
        : existing.district_id
          ? String(existing.district_id)
          : null;
    const villageId: string | null =
      b.villageId !== undefined
        ? b.villageId
          ? String(b.villageId)
          : null
        : existing.village_id
          ? String(existing.village_id)
          : null;
    const status = b.status === 'CLOSED' ? 'CLOSED' : 'ACTIVE';

    if (!name || !donorName || !budgetHead || !(sanctionedAmount > 0) || periodEnd < periodStart) {
      res.status(400).json({ error: 'Invalid grant fields or date period.' });
      return;
    }

    const validProject = db
      .prepare(`SELECT id FROM projects WHERE id = ? AND organization_id = ?`)
      .get(projectId, orgId);
    if (!validProject) {
      res.status(400).json({ error: 'Selected project not found in your NGO.' });
      return;
    }

    const validDistrictId =
      districtId &&
      db.prepare(`SELECT id FROM districts WHERE id = ? AND organization_id = ?`).get(districtId, orgId)
        ? districtId
        : null;
    const validVillageId =
      villageId &&
      db.prepare(`SELECT id FROM villages WHERE id = ? AND organization_id = ?`).get(villageId, orgId)
        ? villageId
        : null;

    db.prepare(
      `UPDATE grants
       SET name = ?, donor_name = ?, budget_head = ?, fund_type = ?, sanctioned_amount = ?,
           period_start = ?, period_end = ?, project_id = ?, district_id = ?, village_id = ?, status = ?
       WHERE id = ? AND organization_id = ?`
    ).run(
      name,
      donorName,
      budgetHead,
      fundType,
      sanctionedAmount,
      periodStart,
      periodEnd,
      projectId,
      validDistrictId,
      validVillageId,
      status,
      id,
      orgId
    );

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'GRANT_UPDATED', 'Grant', ?, ?, ?)`
    ).run(uid('aud'), orgId, user.id, id, JSON.stringify({ name, sanctionedAmount, status }), new Date().toISOString());

    res.json({ ok: true });
  });

  const handleBulkDeleteGrants = (req: AuthedRequest, res: any) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const deleteAll = Boolean(req.body?.deleteAll);
    const rawIds = req.body?.ids;
    const deleteLinkedTransactions = Boolean(req.body?.deleteLinkedTransactions);

    let cleanIds: string[] = [];
    if (deleteAll) {
      const allGrants = db
        .prepare(`SELECT id FROM grants WHERE organization_id = ?`)
        .all(orgId) as { id: string }[];
      cleanIds = allGrants.map((g) => g.id);
    } else {
      if (!Array.isArray(rawIds) || rawIds.length === 0) {
        res.status(400).json({ error: 'Select at least one grant to delete.' });
        return;
      }
      if (rawIds.length > 50000) {
        res.status(400).json({ error: 'Cannot delete more than 50,000 grants in a single request.' });
        return;
      }

      cleanIds = Array.from(
        new Set(
          rawIds
            .map((v) => String(v ?? '').trim())
            .filter((v) => v.length > 0 && v.length <= 128)
        )
      );
      if (cleanIds.length === 0) {
        res.status(400).json({ error: 'No valid grant IDs provided.' });
        return;
      }
    }

    const deletedGrantIds: string[] = [];
    const deletedTxIds: string[] = [];
    const receiptUrlsToRemove: string[] = [];

    db.exec('BEGIN');
    try {
      for (const grantId of cleanIds) {
        const existing = db
          .prepare(`SELECT id, name FROM grants WHERE id = ? AND organization_id = ?`)
          .get(grantId, orgId) as { id: string; name: string } | undefined;
        if (!existing) continue;

        if (deleteLinkedTransactions) {
          const linked = db
            .prepare(
              `SELECT id, receipt_url FROM financial_transactions WHERE grant_id = ? AND organization_id = ?`
            )
            .all(grantId, orgId) as { id: string; receipt_url: string | null }[];
          for (const tx of linked) {
            deletedTxIds.push(tx.id);
            if (tx.receipt_url) receiptUrlsToRemove.push(tx.receipt_url);
          }
          db.prepare(
            `DELETE FROM financial_transactions WHERE grant_id = ? AND organization_id = ?`
          ).run(grantId, orgId);
        } else {
          db.prepare(
            `UPDATE financial_transactions SET grant_id = NULL WHERE grant_id = ? AND organization_id = ?`
          ).run(grantId, orgId);
        }

        const info = db
          .prepare(`DELETE FROM grants WHERE id = ? AND organization_id = ?`)
          .run(grantId, orgId);
        if (Number(info.changes ?? 0) > 0) {
          deletedGrantIds.push(grantId);
        }
      }

      if (deletedGrantIds.length > 0) {
        db.prepare(
          `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
           VALUES (?, ?, ?, 'GRANTS_BULK_DELETED', 'Grant', ?, ?, ?)`
        ).run(
          uid('aud'),
          orgId,
          user.id,
          deletedGrantIds[0],
          JSON.stringify({
            deletedCount: deletedGrantIds.length,
            deletedGrantIds: deletedGrantIds.slice(0, 50),
            deleteLinkedTransactions,
            deletedLinkedTxCount: deletedTxIds.length,
          }),
          new Date().toISOString()
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (deletedTxIds.length > 0) {
      void deleteFinanceEntriesFromPg(deletedTxIds).catch(() => {});
    }
    for (const url of receiptUrlsToRemove) {
      const m = /^\/api\/uploads\/(bill_[0-9a-f-]+\.(?:png|jpg|webp|pdf))$/.exec(url);
      if (m) {
        const uploadsRoot = path.resolve(process.cwd(), 'data', 'uploads');
        const resolved = path.resolve(uploadsRoot, m[1]);
        if (resolved.startsWith(uploadsRoot + path.sep) && fs.existsSync(resolved)) {
          try {
            fs.unlinkSync(resolved);
          } catch {
            // ignore cleanup error
          }
        }
      }
    }

    res.json({
      ok: true,
      deletedCount: deletedGrantIds.length,
      deletedGrantIds,
      deletedTxIds,
    });
  };
  apiRouter.delete('/grants/bulk', requireFinanceAccess, handleBulkDeleteGrants);
  apiRouter.post('/grants/bulk-delete', requireFinanceAccess, handleBulkDeleteGrants);

  apiRouter.delete('/grants/:id', requireFinanceAccess, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const id = String(req.params.id ?? '').trim();
    const deleteLinkedTransactions =
      String(req.query.deleteLinkedTransactions ?? '') === 'true' ||
      Boolean(req.body?.deleteLinkedTransactions);

    const existing = db
      .prepare(`SELECT id, name, donor_name FROM grants WHERE id = ? AND organization_id = ?`)
      .get(id, orgId) as { id: string; name: string; donor_name: string } | undefined;

    if (!existing) {
      res.json({ ok: true, deleted: true, alreadyRemoved: true, id, deletedTransactionsCount: 0 });
      return;
    }

    const deletedTxIds: string[] = [];
    const receiptUrlsToRemove: string[] = [];

    db.exec('BEGIN');
    try {
      if (deleteLinkedTransactions) {
        const linked = db
          .prepare(
            `SELECT id, receipt_url FROM financial_transactions WHERE grant_id = ? AND organization_id = ?`
          )
          .all(id, orgId) as { id: string; receipt_url: string | null }[];
        for (const tx of linked) {
          deletedTxIds.push(tx.id);
          if (tx.receipt_url) receiptUrlsToRemove.push(tx.receipt_url);
        }
        db.prepare(
          `DELETE FROM financial_transactions WHERE grant_id = ? AND organization_id = ?`
        ).run(id, orgId);
      } else {
        db.prepare(
          `UPDATE financial_transactions SET grant_id = NULL WHERE grant_id = ? AND organization_id = ?`
        ).run(id, orgId);
      }

      db.prepare(`DELETE FROM grants WHERE id = ? AND organization_id = ?`).run(id, orgId);

      db.prepare(
        `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
         VALUES (?, ?, ?, 'GRANT_DELETED', 'Grant', ?, ?, ?)`
      ).run(
        uid('aud'),
        orgId,
        user.id,
        id,
        JSON.stringify({
          name: existing.name,
          donorName: existing.donor_name,
          deleteLinkedTransactions,
          deletedLinkedTxCount: deletedTxIds.length,
        }),
        new Date().toISOString()
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    for (const txId of deletedTxIds) {
      void deleteFinanceEntryFromPg(txId).catch(() => {});
    }
    for (const url of receiptUrlsToRemove) {
      const m = /^\/api\/uploads\/(bill_[0-9a-f-]+\.(?:png|jpg|webp|pdf))$/.exec(url);
      if (m) {
        const uploadsRoot = path.resolve(process.cwd(), 'data', 'uploads');
        const resolved = path.resolve(uploadsRoot, m[1]);
        if (resolved.startsWith(uploadsRoot + path.sep) && fs.existsSync(resolved)) {
          try {
            fs.unlinkSync(resolved);
          } catch {
            // ignore cleanup error
          }
        }
      }
    }

    res.json({ ok: true, id, deletedTxIds });
  });

  apiRouter.get('/default-forms/expenditure', requireFinanceAccess, (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const { grants, summary } = loadEnrichedGrants(orgId);

    const projects = db
      .prepare(`SELECT id, code, name FROM projects WHERE organization_id = ? ORDER BY name`)
      .all(orgId) as { id: string; code: string; name: string }[];
    const villages = db
      .prepare(
        `SELECT v.id, v.name, v.district_id AS districtId, d.name AS districtName, t.name AS talukaName
         FROM villages v
         JOIN districts d ON d.id = v.district_id
         JOIN talukas t ON t.id = v.taluka_id
         WHERE v.organization_id = ? ORDER BY d.name, v.name`
      )
      .all(orgId);
    const districts = db
      .prepare(`SELECT id, name FROM districts WHERE organization_id = ? ORDER BY name`)
      .all(orgId);
    const approvers = db
      .prepare(
        `SELECT id, full_name AS fullName, email, role
         FROM users
         WHERE organization_id = ? AND is_active = 1
           AND role IN ('NGO_ADMIN', 'DIRECTOR', 'FINANCE_HEAD', 'PROGRAM_MANAGER')
         ORDER BY full_name`
      )
      .all(orgId);

    const savedUcHeads = db
      .prepare(
        `SELECT id, name, uc_category AS ucCategory
         FROM uc_budget_heads
         WHERE organization_id = ?
         ORDER BY uc_category ASC, name ASC`
      )
      .all(orgId) as { id: string; name: string; ucCategory: UcCategoryKey }[];

    const seenHeadNames = new Set<string>();
    const ucBudgetHeads: { id?: string; name: string; ucCategory: UcCategoryKey; isCustom: boolean }[] = [];

    for (const h of savedUcHeads) {
      const key = h.name.trim().toLowerCase();
      if (!key || seenHeadNames.has(key)) continue;
      seenHeadNames.add(key);
      ucBudgetHeads.push({
        id: h.id,
        name: h.name,
        ucCategory: VALID_UC_CATEGORY_KEYS.has(h.ucCategory) ? h.ucCategory : classifyUcCategory(h.name),
        isCustom: true,
      });
    }

    for (const g of grants) {
      const cleanName = (g.budgetHead ?? '').trim();
      const key = cleanName.toLowerCase();
      if (!cleanName || seenHeadNames.has(key)) continue;
      seenHeadNames.add(key);
      ucBudgetHeads.push({
        name: cleanName,
        ucCategory: classifyUcCategory(cleanName),
        isCustom: false,
      });
    }

    const budgetHeads = ucBudgetHeads.map((h) => h.name);

    res.json({
      schemaVersion: `fin-dyn-${grants.length}-${projects.length}-${savedUcHeads.length}`,
      generatedAt: new Date().toISOString(),
      boundMasterTables: ['grants', 'projects', 'districts', 'villages', 'users', 'uc_budget_heads'],
      grants,
      summary,
      budgetHeads,
      ucBudgetHeads,
      ucCategories: UC_CATEGORIES,
      entryTypes: ['EXPENDITURE', 'FUND_GRANT', 'INCOME'],
      projects,
      districts,
      villages,
      approvers,
      paymentModes: ['NEFT_RTGS', 'PFMS', 'UPI', 'CHEQUE', 'CASH'],
      workflowStages: ['DRAFT', 'SUBMITTED', 'APPROVED', 'PAID'],
    });
  });

  apiRouter.post('/finance/budget-heads', requireFinanceAccess, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const name = String(req.body?.name ?? '').trim().slice(0, 120);
    const rawUcCategory = String(req.body?.ucCategory ?? '')
      .trim()
      .toUpperCase() as UcCategoryKey;

    if (name.length < 2) {
      res.status(400).json({ error: 'Budget Head name must be at least 2 characters.' });
      return;
    }
    if (!VALID_UC_CATEGORY_KEYS.has(rawUcCategory)) {
      res.status(400).json({ error: 'Please choose a valid UC Budget Head Category.' });
      return;
    }

    const now = new Date().toISOString();
    const existing = db
      .prepare(`SELECT id FROM uc_budget_heads WHERE organization_id = ? AND LOWER(name) = LOWER(?)`)
      .get(orgId, name) as { id: string } | undefined;

    let headId: string;
    if (existing) {
      headId = existing.id;
      db.prepare(`UPDATE uc_budget_heads SET name = ?, uc_category = ? WHERE id = ? AND organization_id = ?`).run(
        name,
        rawUcCategory,
        headId,
        orgId
      );
    } else {
      headId = uid('ubh');
      db.prepare(
        `INSERT INTO uc_budget_heads (id, organization_id, name, uc_category, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(headId, orgId, name, rawUcCategory, now);
    }

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'UC_BUDGET_HEAD_SAVED', 'UcBudgetHead', ?, ?, ?)`
    ).run(uid('aud'), orgId, user.id, headId, JSON.stringify({ name, ucCategory: rawUcCategory }), now);

    if (!isOrgPrivateDriveOnly(db, orgId)) {
      void upsertUcBudgetHeadToPg({
        externalId: headId,
        organizationId: orgId,
        name,
        ucCategory: rawUcCategory,
      }).catch((err) => console.error('PG UC head mirror failed:', err));
    }

    res.status(201).json({ id: headId, name, ucCategory: rawUcCategory });
  });

  apiRouter.delete('/finance/budget-heads/:id', requireFinanceAccess, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const id = String(req.params.id ?? '').trim();

    const existing = db
      .prepare(`SELECT id, name FROM uc_budget_heads WHERE id = ? AND organization_id = ?`)
      .get(id, orgId) as { id: string; name: string } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Custom UC Budget Head not found.' });
      return;
    }

    db.prepare(`DELETE FROM uc_budget_heads WHERE id = ? AND organization_id = ?`).run(id, orgId);
    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'UC_BUDGET_HEAD_DELETED', 'UcBudgetHead', ?, ?, ?)`
    ).run(uid('aud'), orgId, user.id, id, JSON.stringify({ name: existing.name }), new Date().toISOString());

    void deleteUcBudgetHeadFromPg(id).catch((err) =>
      console.error('PG UC head delete mirror failed:', err)
    );

    res.json({ ok: true, id });
  });

  apiRouter.post('/finance/expenditure', requireFinanceAccess, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const b = req.body ?? {};

    const entryType = resolveEntryType(b.type ?? b.entryType);
    const grantId = b.grantId ? String(b.grantId).trim() : null;
    const projectId = String(b.projectId ?? '').trim();
    const budgetHead = String(b.budgetHead ?? '').trim();
    const voucherNumber = String(b.voucherNumber ?? '').trim();
    const transactionDate = String(b.transactionDate ?? new Date().toISOString().slice(0, 10)).trim();
    const amount = Number(b.amount ?? 0);
    const paymentMode = ['NEFT_RTGS', 'PFMS', 'UPI', 'CHEQUE', 'CASH'].includes(String(b.paymentMode ?? ''))
      ? String(b.paymentMode)
      : 'NEFT_RTGS';
    const villageId = b.villageId ? String(b.villageId).trim() : null;
    const vendorOrDonor = String(b.vendorOrDonor ?? '').trim() || null;
    const approvedById = b.approvedById ? String(b.approvedById).trim() : null;
    const description = String(b.remarks ?? b.description ?? '').trim() || null;
    const status = b.status === 'DRAFT' ? 'DRAFT' : 'SUBMITTED';

    if (!projectId || !budgetHead || !(amount > 0)) {
      res.status(400).json({ error: 'Project, Budget Head, and positive Amount are required.' });
      return;
    }

    if (!db.prepare(`SELECT id FROM projects WHERE id = ? AND organization_id = ?`).get(projectId, orgId)) {
      res.status(400).json({ error: 'Selected project not found in your organization.' });
      return;
    }

    const savedHeadRows = db
      .prepare(`SELECT name, uc_category AS ucCategory FROM uc_budget_heads WHERE organization_id = ?`)
      .all(orgId) as { name: string; ucCategory: UcCategoryKey }[];
    const savedHeadMap = new Map(savedHeadRows.map((h) => [h.name.trim().toLowerCase(), h.ucCategory]));
    const ucCategory = resolveUcCategory(b.ucCategory, budgetHead, savedHeadMap);

    let fundType: FundType = 'RESTRICTED';
    let resolvedDistrictId: string | null = null;

    if (grantId) {
      const grant = db
        .prepare(`SELECT id, fund_type, district_id FROM grants WHERE id = ? AND organization_id = ?`)
        .get(grantId, orgId) as { id: string; fund_type: string; district_id: string | null } | undefined;
      if (!grant) {
        res.status(404).json({ error: 'Selected grant not found.' });
        return;
      }
      fundType = grant.fund_type === 'UNRESTRICTED' ? 'UNRESTRICTED' : 'RESTRICTED';
      resolvedDistrictId = grant.district_id;
    } else if (entryType === 'INCOME') {
      fundType = 'UNRESTRICTED';
    }

    let validVillageId: string | null = null;
    if (villageId) {
      const vRow = db
        .prepare(`SELECT id, district_id FROM villages WHERE id = ? AND organization_id = ?`)
        .get(villageId, orgId) as { id: string; district_id: string } | undefined;
      if (vRow) {
        validVillageId = vRow.id;
        resolvedDistrictId = vRow.district_id;
      }
    }

    const validApprovedById =
      approvedById &&
      db.prepare(`SELECT id FROM users WHERE id = ? AND organization_id = ?`).get(approvedById, orgId)
        ? approvedById
        : null;

    let receiptUrl: string | null = null;
    if (b.receiptBase64 && typeof b.receiptBase64 === 'string') {
      try {
        receiptUrl = saveValidatedAttachment(b.receiptBase64, 'bill', ['png', 'jpg', 'webp', 'pdf']);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid receipt file' });
        return;
      }
    }

    const id = uid('fin');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO financial_transactions (
         id, organization_id, project_id, activity_id, grant_id, budget_head, uc_category, fund_type,
         village_id, district_id, payment_mode, receipt_url, approved_by_id,
         type, category, amount, currency, transaction_date, voucher_number, vendor_or_donor, description, recorded_by_id, status
       ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      orgId,
      projectId,
      grantId,
      budgetHead,
      ucCategory,
      fundType,
      validVillageId,
      resolvedDistrictId,
      paymentMode,
      receiptUrl,
      validApprovedById,
      entryType,
      budgetHead,
      amount,
      transactionDate,
      voucherNumber || null,
      vendorOrDonor,
      description,
      user.id,
      status
    );

    const auditAction =
      entryType === 'INCOME'
        ? 'INCOME_CREATED'
        : entryType === 'FUND_GRANT'
        ? 'GRANT_RECEIPT_CREATED'
        : 'EXPENDITURE_CREATED';

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, ?, 'FinancialTransaction', ?, ?, ?)`
    ).run(
      uid('aud'),
      orgId,
      user.id,
      auditAction,
      id,
      JSON.stringify({ type: entryType, grantId, budgetHead, ucCategory, amount, paymentMode, status }),
      now
    );

    if (!isOrgPrivateDriveOnly(db, orgId)) {
      void upsertFinanceEntryToPg({
        externalId: id,
        organizationId: orgId,
        entryType,
        projectId,
        grantId,
        ucCategory,
        budgetHead,
        voucherNumber: voucherNumber || null,
        transactionDate,
        amount,
        paymentMode,
        vendorOrDonor,
        status,
        remarks: description,
      }).catch((err) => console.error('PG finance entry mirror failed:', err));
    }

    res.status(201).json({ id, type: entryType, ucCategory, receiptUrl });
  });

  apiRouter.post('/finance/expenditures/bulk-import', requireFinanceAccess, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const rawGrantRows = Array.isArray(req.body?.grantRows) ? req.body.grantRows : [];
    const rawRows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    const rawApprovalUpdates = Array.isArray(req.body?.approvalUpdates) ? req.body.approvalUpdates : [];

    if (rawGrantRows.length === 0 && rawRows.length === 0 && rawApprovalUpdates.length === 0) {
      res.status(400).json({
        error: 'At least one Grant Master, Finance Entry, or Ledger Approval row is required.',
      });
      return;
    }
    if (rawGrantRows.length > 500 || rawRows.length > 1000 || rawApprovalUpdates.length > 1000) {
      res.status(400).json({ error: 'Upload row limit exceeded (max 500 grants / 1,000 entries).' });
      return;
    }

    const orgProjects = db
      .prepare(`SELECT id, code, name FROM projects WHERE organization_id = ?`)
      .all(orgId) as { id: string; code: string; name: string }[];
    const orgGrants = db
      .prepare(
        `SELECT id, name, budget_head, fund_type, project_id, district_id, village_id
         FROM grants WHERE organization_id = ?`
      )
      .all(orgId) as {
      id: string;
      name: string;
      budget_head: string;
      fund_type: string;
      project_id: string;
      district_id: string | null;
      village_id: string | null;
    }[];
    const orgDistricts = db
      .prepare(`SELECT id, name FROM districts WHERE organization_id = ?`)
      .all(orgId) as { id: string; name: string }[];
    const orgVillages = db
      .prepare(`SELECT id, name, district_id FROM villages WHERE organization_id = ?`)
      .all(orgId) as { id: string; name: string; district_id: string }[];
    const orgApprovers = db
      .prepare(
        `SELECT id, LOWER(TRIM(email)) AS email, full_name AS fullName
         FROM users
         WHERE organization_id = ? AND is_active = 1`
      )
      .all(orgId) as { id: string; email: string; fullName: string }[];
    const savedHeadRows = db
      .prepare(`SELECT name, uc_category AS ucCategory FROM uc_budget_heads WHERE organization_id = ?`)
      .all(orgId) as { name: string; ucCategory: UcCategoryKey }[];

    const projectByCode = new Map(orgProjects.map((p) => [p.code.trim().toLowerCase(), p]));
    const projectByName = new Map(orgProjects.map((p) => [p.name.trim().toLowerCase(), p]));
    const projectById = new Map(orgProjects.map((p) => [p.id, p]));
    const grantByName = new Map(orgGrants.map((g) => [g.name.trim().toLowerCase(), g]));
    const districtByName = new Map(orgDistricts.map((d) => [d.name.trim().toLowerCase(), d]));
    const villageByName = new Map(orgVillages.map((v) => [v.name.trim().toLowerCase(), v]));
    const approverByEmail = new Map(orgApprovers.map((a) => [a.email, a.id]));
    const savedHeadMap = new Map(savedHeadRows.map((h) => [h.name.trim().toLowerCase(), h.ucCategory]));

    const allowedModes = new Set(['NEFT_RTGS', 'PFMS', 'UPI', 'CHEQUE', 'CASH']);
    const allowedStatuses = new Set(['DRAFT', 'SUBMITTED', 'APPROVED', 'PAID']);
    const allowedApprovalStatuses = new Set(['DRAFT', 'SUBMITTED', 'APPROVED', 'PAID', 'REJECTED']);

    const insertGrantStmt = db.prepare(
      `INSERT INTO grants (
         id, organization_id, name, donor_name, budget_head, fund_type, sanctioned_amount,
         period_start, period_end, project_id, district_id, village_id, status, created_by_id, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const insertStmt = db.prepare(
      `INSERT INTO financial_transactions (
         id, organization_id, project_id, activity_id, grant_id, budget_head, uc_category, fund_type,
         village_id, district_id, payment_mode, receipt_url, approved_by_id,
         type, category, amount, currency, transaction_date, voucher_number, vendor_or_donor, description, recorded_by_id, status
       ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?)`
    );

    const errors: { sheetName?: string; rowNumber: number; message: string }[] = [];
    let grantsImportedCount = 0;
    let importedCount = 0;
    let approvalsUpdatedCount = 0;
    let totalAmount = 0;
    const now = new Date().toISOString();

    const findProject = (projectRef: string) => {
      if (!projectRef) return undefined;
      const pKey = projectRef.toLowerCase();
      return (
        projectByCode.get(pKey) ??
        projectByName.get(pKey) ??
        orgProjects.find(
          (p) =>
            p.code.toLowerCase() === pKey ||
            p.name.toLowerCase().includes(pKey) ||
            `${p.code} — ${p.name}`.toLowerCase() === pKey
        )
      );
    };

    db.exec('BEGIN');
    try {
      // 1. Grant Master Config rows
      for (let i = 0; i < rawGrantRows.length; i++) {
        const g = (rawGrantRows[i] ?? {}) as Record<string, unknown>;
        const rowNumber =
          typeof g.rowNumber === 'number' && Number.isInteger(g.rowNumber) ? g.rowNumber : i + 2;

        const name = String(g.name ?? '').trim().slice(0, 180);
        const donorName = String(g.donorName ?? '').trim().slice(0, 180);
        const budgetHead = String(g.budgetHead ?? '').trim().slice(0, 160);
        const fundType: FundType =
          String(g.fundType ?? '').trim().toUpperCase() === 'UNRESTRICTED'
            ? 'UNRESTRICTED'
            : 'RESTRICTED';
        const sanctionedAmount = Number(g.sanctionedAmount);
        const periodStart = String(g.periodStart ?? '').trim();
        const periodEnd = String(g.periodEnd ?? '').trim();
        const projectRef = String(g.projectCodeOrName ?? '').trim().slice(0, 160);
        const districtRef = String(g.districtName ?? '').trim().slice(0, 120);
        const villageRef = String(g.villageName ?? '').trim().slice(0, 120);
        const grantStatus =
          String(g.status ?? '').trim().toUpperCase() === 'CLOSED' ? 'CLOSED' : 'ACTIVE';

        if (!name || !donorName || !budgetHead) {
          errors.push({
            sheetName: '1_Grant_Master_Config',
            rowNumber,
            message: 'Grant Name, Donor Name, and Budget Head are required.',
          });
          continue;
        }
        if (!Number.isFinite(sanctionedAmount) || sanctionedAmount <= 0 || sanctionedAmount > 1_000_000_000_000) {
          errors.push({
            sheetName: '1_Grant_Master_Config',
            rowNumber,
            message: 'Sanctioned Amount must be a positive number.',
          });
          continue;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) {
          errors.push({
            sheetName: '1_Grant_Master_Config',
            rowNumber,
            message: 'Valid Period Start and Period End dates are required.',
          });
          continue;
        }
        const matchedProject = findProject(projectRef);
        if (!matchedProject) {
          errors.push({
            sheetName: '1_Grant_Master_Config',
            rowNumber,
            message: `Project "${projectRef}" not found. Check 4_Reference_Lists for exact Project Code.`,
          });
          continue;
        }

        // Skip inserting duplicate grant name if already configured in this org
        const existingGrant = grantByName.get(name.toLowerCase());
        if (existingGrant) {
          continue;
        }

        let resolvedDistrictId: string | null = null;
        let resolvedVillageId: string | null = null;
        if (districtRef) {
          const dRow =
            districtByName.get(districtRef.toLowerCase()) ??
            orgDistricts.find((d) => d.name.toLowerCase().includes(districtRef.toLowerCase()));
          if (dRow) resolvedDistrictId = dRow.id;
        }
        if (villageRef) {
          const vRow =
            villageByName.get(villageRef.toLowerCase()) ??
            orgVillages.find((v) => v.name.toLowerCase().includes(villageRef.toLowerCase()));
          if (vRow) {
            resolvedVillageId = vRow.id;
            resolvedDistrictId = vRow.district_id;
          }
        }

        const grantId = uid('grt');
        insertGrantStmt.run(
          grantId,
          orgId,
          name,
          donorName,
          budgetHead,
          fundType,
          Math.round(sanctionedAmount * 100) / 100,
          periodStart,
          periodEnd,
          matchedProject.id,
          resolvedDistrictId,
          resolvedVillageId,
          grantStatus,
          user.id,
          now
        );

        const createdGrant = {
          id: grantId,
          name,
          budget_head: budgetHead,
          fund_type: fundType,
          project_id: matchedProject.id,
          district_id: resolvedDistrictId,
          village_id: resolvedVillageId,
        };
        orgGrants.push(createdGrant);
        grantByName.set(name.toLowerCase(), createdGrant);

        // Also register custom UC budget head mapping if supplied
        const ucCategory = resolveUcCategory(g.ucCategory, budgetHead, savedHeadMap);
        if (!savedHeadMap.has(budgetHead.toLowerCase())) {
          db.prepare(
            `INSERT OR IGNORE INTO uc_budget_heads (id, organization_id, name, uc_category, created_at)
             VALUES (?, ?, ?, ?, ?)`
          ).run(uid('ubh'), orgId, budgetHead, ucCategory, now);
          savedHeadMap.set(budgetHead.toLowerCase(), ucCategory);
        }

        grantsImportedCount++;
      }

      // 2. Finance Entries (EXPENDITURE / FUND_GRANT / INCOME)
      for (let i = 0; i < rawRows.length; i++) {
        const r = (rawRows[i] ?? {}) as Record<string, unknown>;
        const rowNumber =
          typeof r.rowNumber === 'number' && Number.isInteger(r.rowNumber) ? r.rowNumber : i + 2;

        const entryType = resolveEntryType(r.entryType ?? r.type);
        const projectRef = String(r.projectCodeOrName ?? r.projectCode ?? r.projectName ?? '')
          .trim()
          .slice(0, 160);
        const grantRef = String(r.grantName ?? '').trim().slice(0, 180);
        const rawBudgetHead = String(r.budgetHead ?? '').trim().slice(0, 160);
        const villageRef = String(r.villageName ?? '').trim().slice(0, 120);
        const voucherNumber = String(r.voucherNumber ?? '').trim().slice(0, 80) || null;
        const transactionDate = String(r.transactionDate ?? '').trim();
        const amount = Number(r.amount);
        const rawMode = String(r.paymentMode ?? 'NEFT_RTGS').trim().toUpperCase();
        const paymentMode = allowedModes.has(rawMode) ? rawMode : 'NEFT_RTGS';
        const vendorOrDonor = String(r.vendorOrDonor ?? '').trim().slice(0, 180) || null;
        const rawStatus = String(r.status ?? 'SUBMITTED').trim().toUpperCase();
        const status = allowedStatuses.has(rawStatus) ? rawStatus : 'SUBMITTED';
        const approverEmail = String(r.approverEmail ?? '').trim().toLowerCase();
        const description = String(r.remarks ?? r.description ?? '').trim().slice(0, 500) || null;

        if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000_000) {
          errors.push({
            sheetName: '2_Finance_Entries_Ledger',
            rowNumber,
            message: 'Amount must be a positive number.',
          });
          continue;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(transactionDate)) {
          errors.push({
            sheetName: '2_Finance_Entries_Ledger',
            rowNumber,
            message: 'Transaction date must be a valid date.',
          });
          continue;
        }

        // Match optional grant strictly within caller's organization (including grants just created above)
        let matchedGrant: (typeof orgGrants)[number] | undefined;
        if (grantRef) {
          const gKey = grantRef.toLowerCase();
          matchedGrant =
            grantByName.get(gKey) ??
            orgGrants.find((g) => g.name.toLowerCase().includes(gKey));
          if (!matchedGrant) {
            errors.push({
              sheetName: '2_Finance_Entries_Ledger',
              rowNumber,
              message: `Grant "${grantRef}" not found. Add it in 1_Grant_Master_Config or check 4_Reference_Lists.`,
            });
            continue;
          }
        }

        let matchedProject = findProject(projectRef);
        if (!matchedProject && matchedGrant) {
          matchedProject = projectById.get(matchedGrant.project_id);
        }
        if (!matchedProject) {
          errors.push({
            sheetName: '2_Finance_Entries_Ledger',
            rowNumber,
            message: projectRef
              ? `Project "${projectRef}" not found. Check 4_Reference_Lists sheet for exact Project Code.`
              : 'Project Code or Name is required.',
          });
          continue;
        }

        const budgetHead = rawBudgetHead || matchedGrant?.budget_head || '';
        if (!budgetHead) {
          errors.push({
            sheetName: '2_Finance_Entries_Ledger',
            rowNumber,
            message: 'Budget Head is required.',
          });
          continue;
        }

        const ucCategory = resolveUcCategory(r.ucCategory, budgetHead, savedHeadMap);
        const fundType: FundType =
          matchedGrant?.fund_type === 'UNRESTRICTED' || (!matchedGrant && entryType === 'INCOME')
            ? 'UNRESTRICTED'
            : 'RESTRICTED';
        let resolvedDistrictId: string | null = matchedGrant?.district_id ?? null;
        let validVillageId: string | null = matchedGrant?.village_id ?? null;

        if (villageRef) {
          const vKey = villageRef.toLowerCase();
          const vRow =
            villageByName.get(vKey) ??
            orgVillages.find((v) => v.name.toLowerCase().includes(vKey));
          if (vRow) {
            validVillageId = vRow.id;
            resolvedDistrictId = vRow.district_id;
          }
        }

        const matchedApproverId = approverEmail ? approverByEmail.get(approverEmail) ?? null : null;
        const approverId =
          status === 'APPROVED' || status === 'PAID'
            ? matchedApproverId ?? user.id
            : matchedApproverId;
        const roundedAmt = Math.round(amount * 100) / 100;

        insertStmt.run(
          uid('fin'),
          orgId,
          matchedProject.id,
          matchedGrant?.id ?? null,
          budgetHead,
          ucCategory,
          fundType,
          validVillageId,
          resolvedDistrictId,
          paymentMode,
          approverId,
          entryType,
          budgetHead,
          roundedAmt,
          transactionDate,
          voucherNumber,
          vendorOrDonor,
          description,
          user.id,
          status
        );

        importedCount++;
        totalAmount += roundedAmt;
      }

      // 3. Ledger & Approvals Batch Status Updates
      for (let i = 0; i < rawApprovalUpdates.length; i++) {
        const u = (rawApprovalUpdates[i] ?? {}) as Record<string, unknown>;
        const rowNumber =
          typeof u.rowNumber === 'number' && Number.isInteger(u.rowNumber) ? u.rowNumber : i + 2;
        const voucherNumber = String(u.voucherNumber ?? '').trim().slice(0, 80);
        const newStatus = String(u.status ?? '').trim().toUpperCase();
        const approverEmail = String(u.approverEmail ?? '').trim().toLowerCase();
        const remarks = String(u.remarks ?? '').trim().slice(0, 400);

        if (!voucherNumber || !allowedApprovalStatuses.has(newStatus)) {
          errors.push({
            sheetName: '3_Ledger_Approvals_Update',
            rowNumber,
            message: 'Valid Voucher No and Approval Status are required.',
          });
          continue;
        }

        const existingTx = db
          .prepare(
            `SELECT id, description FROM financial_transactions
             WHERE organization_id = ? AND LOWER(TRIM(voucher_number)) = LOWER(TRIM(?))
             ORDER BY rowid DESC LIMIT 1`
          )
          .get(orgId, voucherNumber) as { id: string; description: string | null } | undefined;

        if (!existingTx) {
          errors.push({
            sheetName: '3_Ledger_Approvals_Update',
            rowNumber,
            message: `Voucher "${voucherNumber}" not found in your NGO ledger.`,
          });
          continue;
        }

        const approverId =
          (approverEmail ? approverByEmail.get(approverEmail) : null) ??
          (newStatus === 'APPROVED' || newStatus === 'PAID' ? user.id : null);
        const updatedDesc = remarks
          ? existingTx.description
            ? `${existingTx.description} | Approval: ${remarks}`.slice(0, 500)
            : remarks
          : existingTx.description;

        db.prepare(
          `UPDATE financial_transactions
           SET status = ?, approved_by_id = COALESCE(?, approved_by_id), description = ?
           WHERE id = ? AND organization_id = ?`
        ).run(newStatus, approverId, updatedDesc, existingTx.id, orgId);

        approvalsUpdatedCount++;
      }

      if (grantsImportedCount > 0 || importedCount > 0 || approvalsUpdatedCount > 0) {
        db.prepare(
          `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
           VALUES (?, ?, ?, 'EXPENDITURE_BULK_IMPORTED', 'FinancialTransaction', ?, ?, ?)`
        ).run(
          uid('aud'),
          orgId,
          user.id,
          orgId,
          JSON.stringify({
            grantsImportedCount,
            importedCount,
            approvalsUpdatedCount,
            skippedCount: errors.length,
            totalAmount,
          }),
          now
        );
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    res.status(201).json({
      ok: true,
      grantsImportedCount,
      importedCount,
      approvalsUpdatedCount,
      skippedCount: errors.length,
      totalAmount: Math.round(totalAmount * 100) / 100,
      errors,
    });
  });

  apiRouter.patch('/finance/:id/workflow', requireFinanceAccess, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const { id } = req.params;
    const status = String(req.body?.status ?? '');
    const allowed = ['DRAFT', 'SUBMITTED', 'APPROVED', 'PAID', 'REJECTED'];

    if (!allowed.includes(status)) {
      res.status(400).json({ error: `Status must be one of: ${allowed.join(', ')}` });
      return;
    }

    const existing = db
      .prepare(`SELECT id FROM financial_transactions WHERE id = ? AND organization_id = ?`)
      .get(id, orgId);
    if (!existing) {
      res.status(404).json({ error: 'Transaction not found' });
      return;
    }

    const approverId = status === 'APPROVED' || status === 'PAID' ? user.id : null;
    db.prepare(
      `UPDATE financial_transactions
       SET status = ?, approved_by_id = COALESCE(?, approved_by_id)
       WHERE id = ? AND organization_id = ?`
    ).run(status, approverId, id, orgId);

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'EXPENDITURE_WORKFLOW_UPDATED', 'FinancialTransaction', ?, ?, ?)`
    ).run(uid('aud'), orgId, user.id, id, JSON.stringify({ status }), new Date().toISOString());

    res.json({ ok: true, status });
  });

  const handleBulkDeleteFinance = (req: AuthedRequest, res: any) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const deleteAll = Boolean(req.body?.deleteAll);
    const projectId =
      typeof req.body?.projectId === 'string' && req.body.projectId.trim() && req.body.projectId !== 'ALL'
        ? req.body.projectId.trim()
        : null;
    const rawIds = req.body?.ids;

    let cleanIds: string[] = [];
    if (deleteAll) {
      const rows = projectId
        ? (db
            .prepare(`SELECT id FROM financial_transactions WHERE organization_id = ? AND project_id = ?`)
            .all(orgId, projectId) as { id: string }[])
        : (db
            .prepare(`SELECT id FROM financial_transactions WHERE organization_id = ?`)
            .all(orgId) as { id: string }[]);
      cleanIds = rows.map((r) => r.id);
    } else {
      if (!Array.isArray(rawIds) || rawIds.length === 0) {
        res.status(400).json({ error: 'Select at least one ledger entry to delete.' });
        return;
      }
      if (rawIds.length > 50000) {
        res.status(400).json({ error: 'Cannot delete more than 50,000 entries in a single request.' });
        return;
      }

      cleanIds = Array.from(
        new Set(
          rawIds
            .map((v) => String(v ?? '').trim())
            .filter((v) => v.length > 0 && v.length <= 128)
        )
      );
      if (cleanIds.length === 0) {
        res.status(400).json({ error: 'No valid entry IDs provided.' });
        return;
      }
    }

    const deletedIds: string[] = [];
    const receiptUrlsToRemove: string[] = [];

    db.exec('BEGIN');
    try {
      for (const txId of cleanIds) {
        const existing = db
          .prepare(
            `SELECT id, receipt_url FROM financial_transactions WHERE id = ? AND organization_id = ?`
          )
          .get(txId, orgId) as { id: string; receipt_url: string | null } | undefined;
        if (!existing) continue;

        const info = db
          .prepare(`DELETE FROM financial_transactions WHERE id = ? AND organization_id = ?`)
          .run(txId, orgId);
        if (Number(info.changes ?? 0) > 0) {
          deletedIds.push(txId);
          if (existing.receipt_url) receiptUrlsToRemove.push(existing.receipt_url);
        }
      }

      if (deletedIds.length > 0) {
        db.prepare(
          `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
           VALUES (?, ?, ?, 'FINANCE_ENTRIES_BULK_DELETED', 'FinancialTransaction', ?, ?, ?)`
        ).run(
          uid('aud'),
          orgId,
          user.id,
          deletedIds[0],
          JSON.stringify({ deletedCount: deletedIds.length, deletedIds: deletedIds.slice(0, 50) }),
          new Date().toISOString()
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (deletedIds.length > 0) {
      void deleteFinanceEntriesFromPg(deletedIds).catch(() => {});
    }
    for (const url of receiptUrlsToRemove) {
      const m = /^\/api\/uploads\/(bill_[0-9a-f-]+\.(?:png|jpg|webp|pdf))$/.exec(url);
      if (m) {
        const uploadsRoot = path.resolve(process.cwd(), 'data', 'uploads');
        const resolved = path.resolve(uploadsRoot, m[1]);
        if (resolved.startsWith(uploadsRoot + path.sep) && fs.existsSync(resolved)) {
          try {
            fs.unlinkSync(resolved);
          } catch {
            // ignore cleanup error
          }
        }
      }
    }

    res.json({ ok: true, deletedCount: deletedIds.length, deletedIds });
  };
  apiRouter.delete('/finance/bulk', requireFinanceAccess, handleBulkDeleteFinance);
  apiRouter.post('/finance/bulk-delete', requireFinanceAccess, handleBulkDeleteFinance);

  // Filtered Utilization Certificate (UC) ledger endpoint with Grant Period DD-MM-YYYY date range, search & pagination
  apiRouter.get('/finance/uc', requireFinanceAccess, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId;
    if (!orgId) {
      res.status(400).json({ error: 'Organization context required' });
      return;
    }

    const rawFrom = String(req.query.grant_period_from ?? '').trim();
    const rawTo = String(req.query.grant_period_to ?? '').trim();
    const validation = validateGrantPeriodRange(rawFrom, rawTo);
    if (!validation.valid) {
      res.status(400).json({ error: validation.error || 'Invalid Grant Period date range.' });
      return;
    }

    const rawGrantId = String(req.query.grantId ?? '').trim();
    const grantId = rawGrantId && rawGrantId !== 'ALL' && rawGrantId !== 'ALL_GRANTS' ? rawGrantId : '';
    const search = String(req.query.search ?? '').trim().slice(0, 120);
    const page = Math.max(1, Math.floor(Number(req.query.page ?? 1) || 1));
    const limit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit ?? 10) || 10)));

    let resolvedGrantProjectId: string | null = null;
    if (grantId) {
      const grantRow = db
        .prepare(`SELECT id, project_id FROM grants WHERE id = ? AND organization_id = ?`)
        .get(grantId, orgId) as { id: string; project_id: string } | undefined;
      if (!grantRow) {
        res.status(404).json({ error: 'Selected grant not found.' });
        return;
      }
      resolvedGrantProjectId = grantRow.project_id;
    }

    const whereParts: string[] = ['f.organization_id = ?'];
    const params: (string | number)[] = [orgId];

    if (grantId && resolvedGrantProjectId) {
      whereParts.push('(f.grant_id = ? OR (f.grant_id IS NULL AND f.project_id = ?))');
      params.push(grantId, resolvedGrantProjectId);
    }
    if (validation.fromIso) {
      whereParts.push('substr(f.transaction_date, 1, 10) >= ?');
      params.push(validation.fromIso);
    }
    if (validation.toIso) {
      whereParts.push('substr(f.transaction_date, 1, 10) <= ?');
      params.push(validation.toIso);
    }
    if (search) {
      const pattern = `%${search.toLowerCase()}%`;
      whereParts.push(
        `(LOWER(COALESCE(f.budget_head, '')) LIKE ? OR LOWER(COALESCE(f.category, '')) LIKE ? OR LOWER(COALESCE(f.voucher_number, '')) LIKE ? OR LOWER(COALESCE(f.vendor_or_donor, '')) LIKE ? OR LOWER(COALESCE(f.description, '')) LIKE ?)`
      );
      params.push(pattern, pattern, pattern, pattern, pattern);
    }

    const whereSql = whereParts.join(' AND ');
    const rows = db
      .prepare(
        `SELECT f.*, p.name AS project_name, a.name AS activity_name,
                u.full_name AS recorded_by_name, g.name AS grant_name, v.name AS village_name
         FROM financial_transactions f
         LEFT JOIN projects p ON p.id = f.project_id
         LEFT JOIN activities a ON a.id = f.activity_id
         LEFT JOIN users u ON u.id = f.recorded_by_id
         LEFT JOIN grants g ON g.id = f.grant_id
         LEFT JOIN villages v ON v.id = f.village_id
         WHERE ${whereSql}
         ORDER BY f.transaction_date DESC, f.id DESC
         LIMIT 5000`
      )
      .all(...params) as Record<string, unknown>[];

    const transactions = rows.map((r) => ({
      id: String(r.id),
      organizationId: String(r.organization_id),
      projectId: String(r.project_id ?? ''),
      projectName: String(r.project_name ?? ''),
      activityId: r.activity_id ? String(r.activity_id) : null,
      activityName: r.activity_name ? String(r.activity_name) : null,
      grantId: r.grant_id ? String(r.grant_id) : null,
      grantName: r.grant_name ? String(r.grant_name) : null,
      budgetHead: r.budget_head ? String(r.budget_head) : String(r.category ?? ''),
      ucCategory: r.uc_category ? (String(r.uc_category) as UcCategoryKey) : null,
      fundType: r.fund_type ? String(r.fund_type) : 'RESTRICTED',
      villageId: r.village_id ? String(r.village_id) : null,
      villageName: r.village_name ? String(r.village_name) : null,
      paymentMode: r.payment_mode ? String(r.payment_mode) : null,
      receiptUrl: r.receipt_url ? String(r.receipt_url) : null,
      type: String(r.type ?? 'EXPENDITURE'),
      category: String(r.category ?? r.budget_head ?? ''),
      amount: Number(r.amount ?? 0),
      currency: String(r.currency ?? 'INR'),
      transactionDate: String(r.transaction_date ?? ''),
      voucherNumber: r.voucher_number ? String(r.voucher_number) : null,
      vendorOrDonor: r.vendor_or_donor ? String(r.vendor_or_donor) : null,
      description: r.description ? String(r.description) : null,
      recordedById: String(r.recorded_by_id ?? ''),
      recordedByName: String(r.recorded_by_name ?? ''),
      status: String(r.status ?? 'PAID'),
    }));

    const totalCount = transactions.length;
    const totalPages = Math.max(1, Math.ceil(totalCount / limit));
    const safePage = Math.min(page, totalPages);
    const startIdx = (safePage - 1) * limit;
    const pagedTransactions = transactions.slice(startIdx, startIdx + limit);

    res.json({
      ok: true,
      transactions,
      pagedTransactions,
      totalCount,
      page: safePage,
      limit,
      totalPages,
      appliedFilter: {
        grantPeriodFrom: formatIsoToQueryDDMMYYYY(validation.fromIso),
        grantPeriodTo: formatIsoToQueryDDMMYYYY(validation.toIso),
        grantPeriodFromIso: validation.fromIso,
        grantPeriodToIso: validation.toIso,
        grantId: grantId || null,
        search,
      },
    });
  });

  apiRouter.delete('/finance/:id', requireFinanceAccess, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const id = String(req.params.id ?? '').trim();

    const existing = db
      .prepare(
        `SELECT id, voucher_number, budget_head, amount, receipt_url
         FROM financial_transactions
         WHERE id = ? AND organization_id = ?`
      )
      .get(id, orgId) as
      | {
          id: string;
          voucher_number: string | null;
          budget_head: string | null;
          amount: number;
          receipt_url: string | null;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Finance entry not found' });
      return;
    }

    db.prepare(`DELETE FROM financial_transactions WHERE id = ? AND organization_id = ?`).run(
      id,
      orgId
    );

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'FINANCE_ENTRY_DELETED', 'FinancialTransaction', ?, ?, ?)`
    ).run(
      uid('aud'),
      orgId,
      user.id,
      id,
      JSON.stringify({
        voucherNumber: existing.voucher_number,
        budgetHead: existing.budget_head,
        amount: existing.amount,
      }),
      new Date().toISOString()
    );

    void deleteFinanceEntryFromPg(id).catch(() => {});

    if (existing.receipt_url) {
      const m = /^\/api\/uploads\/(bill_[0-9a-f-]+\.(?:png|jpg|webp|pdf))$/.exec(
        existing.receipt_url
      );
      if (m) {
        const uploadsRoot = path.resolve(process.cwd(), 'data', 'uploads');
        const resolved = path.resolve(uploadsRoot, m[1]);
        if (resolved.startsWith(uploadsRoot + path.sep) && fs.existsSync(resolved)) {
          try {
            fs.unlinkSync(resolved);
          } catch {
            // ignore cleanup error
          }
        }
      }
    }

    res.json({ ok: true, id });
  });

  // =========================================================================
  // MODULE 3: CUSTOM FORM AUTO-GENERATED DASHBOARD & AUTO-REPORT ANALYTICS
  // =========================================================================

  apiRouter.get('/forms/:id/auto-analytics', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId;
    if (!orgId) {
      res.status(400).json({ error: 'Organization context required' });
      return;
    }

    const { id } = req.params;
    const formRow = db
      .prepare(
        `SELECT f.*, p.name AS project_name, p.code AS project_code
         FROM form_templates f
         JOIN projects p ON p.id = f.project_id
         WHERE f.id = ? AND f.organization_id = ?`
      )
      .get(id, orgId) as Record<string, unknown> | undefined;

    if (!formRow) {
      res.status(404).json({ error: 'Custom form not found' });
      return;
    }

    const fields = (
      db
        .prepare(`SELECT * FROM form_fields WHERE form_id = ? ORDER BY order_index ASC`)
        .all(id) as Record<string, unknown>[]
    ).map((f) => ({
      id: String(f.id),
      fieldKey: String(f.field_key),
      label: String(f.label),
      fieldType: String(f.field_type) as FormField['fieldType'],
      isRequired: Boolean(f.is_required),
      orderIndex: Number(f.order_index),
      optionsJson: f.options_json ? JSON.parse(String(f.options_json)) : null,
    }));

    const scope = getUserScopeFilter(user);
    const subRows = db
      .prepare(
        `SELECT s.*, v.name AS village_name, v.latitude AS village_lat, v.longitude AS village_lng,
                tk.name AS taluka_name, d.name AS district_name, u.full_name AS submitted_by_name
         FROM form_submissions s
         LEFT JOIN villages v ON v.id = s.village_id
         LEFT JOIN talukas tk ON tk.id = v.taluka_id
         LEFT JOIN districts d ON d.id = v.district_id
         JOIN users u ON u.id = s.submitted_by_id
         WHERE s.organization_id = ? AND s.form_id = ?
         ORDER BY s.collected_at DESC`
      )
      .all(orgId, id) as Record<string, unknown>[];

    const submissions = subRows
      .filter((s) => {
        if (scope.unrestricted) return true;
        if (!scope.projectIds.includes(String(s.project_id))) return false;
        if (s.village_id && !scope.villageIds.includes(String(s.village_id))) return false;
        return true;
      })
      .map((s) => ({
        id: String(s.id),
        status: String(s.status) as any,
        beneficiaryCount: Number(s.beneficiary_count ?? 0),
        villageId: s.village_id ? String(s.village_id) : null,
        villageName: s.village_name ? String(s.village_name) : null,
        talukaName: s.taluka_name ? String(s.taluka_name) : null,
        districtName: s.district_name ? String(s.district_name) : null,
        submittedByName: String(s.submitted_by_name),
        collectedAt: String(s.collected_at),
        gpsLat: s.gps_lat !== null ? Number(s.gps_lat) : s.village_lat !== null ? Number(s.village_lat) : null,
        gpsLng: s.gps_lng !== null ? Number(s.gps_lng) : s.village_lng !== null ? Number(s.village_lng) : null,
        dataJson: JSON.parse(String(s.data_json || '{}')) as Record<string, unknown>,
      }));

    const analytics = buildCustomFormAutoAnalytics(fields, submissions);

    res.json({
      form: {
        id: String(formRow.id),
        title: String(formRow.title),
        description: formRow.description ? String(formRow.description) : null,
        projectName: `${formRow.project_code} — ${formRow.project_name}`,
        fields,
      },
      analytics,
      submissions,
    });
  });

  // =========================================================================
  // MODULE 4: CENTRAL REPORTS & ANALYTICS HUB + AI SUMMARY + SCHEDULES
  // =========================================================================

  apiRouter.get('/reports/catalog', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId;
    if (!orgId) {
      res.json({ catalog: [], filters: {} });
      return;
    }

    const canFinance = FINANCE_ROLES.includes(user.role);
    const scope = getUserScopeFilter(user);

    const customForms = db
      .prepare(
        `SELECT f.id, f.title, p.code AS project_code,
                (SELECT COUNT(*) FROM form_submissions s WHERE s.form_id = f.id) AS submission_count
         FROM form_templates f
         JOIN projects p ON p.id = f.project_id
         WHERE f.organization_id = ?
         ORDER BY f.created_at DESC`
      )
      .all(orgId) as { id: string; title: string; project_code: string; submission_count: number }[];

    const catalog: {
      key: string;
      module: 'MODULE_1' | 'MODULE_2' | 'CUSTOM_FORM';
      title: string;
      subtitle: string;
      recordCount?: number;
    }[] = [
      {
        key: 'module1_activities',
        module: 'MODULE_1',
        title: 'Projects, Targets & Daily Field Progress',
        subtitle: 'Indicator achievement vs target, beneficiaries, and village progress',
      },
    ];

    if (canFinance) {
      catalog.push({
        key: 'module2_finance',
        module: 'MODULE_2',
        title: 'Finance, Grants & Expenditure Utilization',
        subtitle: 'Sanctioned vs Utilized, Burn Rate, Restricted vs Unrestricted funds',
      });
    }

    for (const f of customForms) {
      catalog.push({
        key: `form:${f.id}`,
        module: 'CUSTOM_FORM',
        title: f.title,
        subtitle: `Auto-Generated Custom Form Report · ${f.project_code}`,
        recordCount: Number(f.submission_count ?? 0),
      });
    }

    const projects = (
      db
        .prepare(`SELECT id, code, name FROM projects WHERE organization_id = ? ORDER BY name`)
        .all(orgId) as { id: string; code: string; name: string }[]
    ).filter((p) => scope.unrestricted || scope.projectIds.includes(p.id));

    const targets = db
      .prepare(`SELECT id, title, project_id AS projectId FROM targets WHERE organization_id = ? ORDER BY title`)
      .all(orgId);
    const districts = db
      .prepare(`SELECT id, name FROM districts WHERE organization_id = ? ORDER BY name`)
      .all(orgId);
    const talukas = db
      .prepare(`SELECT id, name, district_id AS districtId FROM talukas WHERE organization_id = ? ORDER BY name`)
      .all(orgId);
    const villages = (
      db
        .prepare(
          `SELECT id, name, taluka_id AS talukaId, district_id AS districtId, latitude, longitude
           FROM villages WHERE organization_id = ? ORDER BY name`
        )
        .all(orgId) as { id: string; name: string; talukaId: string; districtId: string; latitude: number | null; longitude: number | null }[]
    ).filter((v) => scope.unrestricted || scope.villageIds.includes(v.id));

    const grants = canFinance
      ? db
          .prepare(`SELECT id, name, donor_name AS donorName FROM grants WHERE organization_id = ? ORDER BY name`)
          .all(orgId)
      : [];

    const users = db
      .prepare(`SELECT id, full_name AS fullName, role FROM users WHERE organization_id = ? AND is_active = 1 ORDER BY full_name`)
      .all(orgId);

    res.json({
      catalog,
      filters: { projects, targets, districts, talukas, villages, grants, users },
    });
  });

  apiRouter.get('/reports/dataset/:reportKey', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId;
    if (!orgId) {
      res.status(400).json({ error: 'Organization context required' });
      return;
    }

    const reportKey = String(req.params.reportKey || 'module1_activities');
    const q = {
      startDate: String(req.query.startDate ?? ''),
      endDate: String(req.query.endDate ?? ''),
      projectId: String(req.query.projectId ?? 'ALL'),
      targetId: String(req.query.targetId ?? 'ALL'),
      districtId: String(req.query.districtId ?? 'ALL'),
      talukaId: String(req.query.talukaId ?? 'ALL'),
      villageId: String(req.query.villageId ?? 'ALL'),
      grantId: String(req.query.grantId ?? 'ALL'),
      userId: String(req.query.userId ?? 'ALL'),
    };
    const scope = getUserScopeFilter(user);

    // --- MODULE 2: FINANCE REPORT (STRICT RBAC) ---
    if (reportKey === 'module2_finance') {
      if (!FINANCE_ROLES.includes(user.role)) {
        res.status(403).json({ error: 'Forbidden: Finance reports are restricted to authorized finance roles.' });
        return;
      }

      const { grants, summary } = loadEnrichedGrants(orgId);
      const rawTx = db
        .prepare(
          `SELECT f.*, p.code AS project_code, p.name AS project_name,
                  g.name AS grant_name, v.name AS village_name, v.latitude AS village_lat, v.longitude AS village_lng,
                  d.name AS district_name, u.full_name AS recorded_by_name
           FROM financial_transactions f
           JOIN projects p ON p.id = f.project_id
           LEFT JOIN grants g ON g.id = f.grant_id
           LEFT JOIN villages v ON v.id = f.village_id
           LEFT JOIN districts d ON d.id = COALESCE(f.district_id, v.district_id)
           JOIN users u ON u.id = f.recorded_by_id
           WHERE f.organization_id = ?
           ORDER BY f.transaction_date DESC`
        )
        .all(orgId) as Record<string, unknown>[];

      const filteredTx = rawTx.filter((r) => {
        if (q.projectId !== 'ALL' && String(r.project_id) !== q.projectId) return false;
        if (q.grantId !== 'ALL' && String(r.grant_id ?? '') !== q.grantId) return false;
        if (q.districtId !== 'ALL' && String(r.district_id ?? '') !== q.districtId) return false;
        if (q.villageId !== 'ALL' && String(r.village_id ?? '') !== q.villageId) return false;
        if (q.userId !== 'ALL' && String(r.recorded_by_id) !== q.userId) return false;
        if (q.startDate && String(r.transaction_date) < q.startDate) return false;
        if (q.endDate && String(r.transaction_date) > q.endDate) return false;
        return true;
      });

      const totalExp = filteredTx
        .filter((t) => t.type === 'EXPENDITURE' && t.status !== 'REJECTED')
        .reduce((acc, t) => acc + Number(t.amount), 0);

      const monthMap = new Map<string, number>();
      const headMap = new Map<string, number>();
      const villageMap = new Map<string, { id: string; name: string; lat: number; lng: number; value: number; count: number }>();

      for (const t of filteredTx) {
        if (t.type !== 'EXPENDITURE' || t.status === 'REJECTED') continue;
        const m = String(t.transaction_date).slice(0, 7);
        monthMap.set(m, (monthMap.get(m) ?? 0) + Number(t.amount));
        const head = String(t.budget_head || t.category || 'General');
        headMap.set(head, (headMap.get(head) ?? 0) + Number(t.amount));
        if (t.village_id && t.village_lat !== null && t.village_lng !== null) {
          const vid = String(t.village_id);
          const curr = villageMap.get(vid) ?? {
            id: vid,
            name: String(t.village_name),
            lat: Number(t.village_lat),
            lng: Number(t.village_lng),
            value: 0,
            count: 0,
          };
          curr.value += Number(t.amount);
          curr.count += 1;
          villageMap.set(vid, curr);
        }
      }

      res.json({
        reportKey,
        module: 'MODULE_2',
        title: 'Finance, Grants & Expenditure Utilization',
        kpis: [
          { label: 'Total Sanctioned (INR)', value: `₹${summary.totalSanctioned.toLocaleString('en-IN')}` },
          { label: 'Filtered Expenditure', value: `₹${totalExp.toLocaleString('en-IN')}` },
          { label: 'Overall Burn Rate', value: `${summary.overallBurnRatePct}%` },
          {
            label: 'Restricted / Unrestricted',
            value: `${Math.round((summary.restrictedSanctioned / Math.max(1, summary.totalSanctioned)) * 100)}% / ${Math.round((summary.unrestrictedSanctioned / Math.max(1, summary.totalSanctioned)) * 100)}%`,
          },
        ],
        columns: [
          'Date',
          'Grant',
          'Budget Head',
          'Fund Type',
          'Project',
          'Village',
          'Voucher',
          'Payment Mode',
          'Status',
          'Amount (INR)',
        ],
        rows: filteredTx.map((t) => ({
          Date: String(t.transaction_date),
          Grant: t.grant_name ? String(t.grant_name) : String(t.vendor_or_donor || 'Direct'),
          'Budget Head': String(t.budget_head || t.category),
          'Fund Type': String(t.fund_type || 'RESTRICTED'),
          Project: `${t.project_code} — ${t.project_name}`,
          Village: t.village_name ? String(t.village_name) : '—',
          Voucher: t.voucher_number ? String(t.voucher_number) : '—',
          'Payment Mode': t.payment_mode ? String(t.payment_mode) : '—',
          Status: String(t.status),
          'Amount (INR)': Number(t.amount),
        })),
        analyzedSummaryRows: grants.map((g) => ({
          Grant: g.name,
          Donor: g.donorName,
          'Fund Type': g.fundType,
          'Budget Head': g.budgetHead,
          'Sanctioned (INR)': g.sanctionedAmount,
          'Utilized (INR)': g.utilizedAmount,
          'Balance (INR)': g.balanceAmount,
          'Burn Rate (%)': g.burnRatePct,
        })),
        charts: {
          trendLabel: 'Monthly Expenditure Trend (INR)',
          trend: Array.from(monthMap.entries())
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([label, value]) => ({ label, value })),
          breakdownLabel: 'Expenditure by Budget Head (INR)',
          breakdown: Array.from(headMap.entries())
            .map(([name, value]) => ({ name, value }))
            .sort((a, b) => b.value - a.value),
        },
        mapPoints: Array.from(villageMap.values()).map((p) => ({
          ...p,
          metricLabel: `₹${p.value.toLocaleString('en-IN')} (${p.count} vouchers)`,
        })),
      });
      return;
    }

    // --- MODULE 3: CUSTOM FORM REPORT ---
    if (reportKey.startsWith('form:')) {
      const formId = reportKey.slice(5);
      const formRow = db
        .prepare(
          `SELECT f.*, p.code AS project_code, p.name AS project_name
           FROM form_templates f
           JOIN projects p ON p.id = f.project_id
           WHERE f.id = ? AND f.organization_id = ?`
        )
        .get(formId, orgId) as Record<string, unknown> | undefined;

      if (!formRow) {
        res.status(404).json({ error: 'Custom form report not found' });
        return;
      }

      const fields = (
        db
          .prepare(`SELECT * FROM form_fields WHERE form_id = ? ORDER BY order_index ASC`)
          .all(formId) as Record<string, unknown>[]
      ).map((f) => ({
        fieldKey: String(f.field_key),
        label: String(f.label),
        fieldType: String(f.field_type) as FormField['fieldType'],
      }));

      const subRows = db
        .prepare(
          `SELECT s.*, v.name AS village_name, v.taluka_id, v.district_id, v.latitude AS v_lat, v.longitude AS v_lng,
                  tk.name AS taluka_name, d.name AS district_name, u.full_name AS submitted_by_name
           FROM form_submissions s
           LEFT JOIN villages v ON v.id = s.village_id
           LEFT JOIN talukas tk ON tk.id = v.taluka_id
           LEFT JOIN districts d ON d.id = v.district_id
           JOIN users u ON u.id = s.submitted_by_id
           WHERE s.organization_id = ? AND s.form_id = ?
           ORDER BY s.collected_at DESC`
        )
        .all(orgId, formId) as Record<string, unknown>[];

      const filtered = subRows.filter((s) => {
        if (!scope.unrestricted) {
          if (!scope.projectIds.includes(String(s.project_id))) return false;
          if (s.village_id && !scope.villageIds.includes(String(s.village_id))) return false;
        }
        if (q.projectId !== 'ALL' && String(s.project_id) !== q.projectId) return false;
        if (q.districtId !== 'ALL' && String(s.district_id ?? '') !== q.districtId) return false;
        if (q.talukaId !== 'ALL' && String(s.taluka_id ?? '') !== q.talukaId) return false;
        if (q.villageId !== 'ALL' && String(s.village_id ?? '') !== q.villageId) return false;
        if (q.userId !== 'ALL' && String(s.submitted_by_id) !== q.userId) return false;
        const dStr = String(s.collected_at).slice(0, 10);
        if (q.startDate && dStr < q.startDate) return false;
        if (q.endDate && dStr > q.endDate) return false;
        return true;
      });

      const parsedSubs = filtered.map((s) => ({
        status: String(s.status) as any,
        beneficiaryCount: Number(s.beneficiary_count ?? 0),
        villageName: s.village_name ? String(s.village_name) : 'Unassigned',
        collectedAt: String(s.collected_at),
        dataJson: JSON.parse(String(s.data_json || '{}')) as Record<string, unknown>,
      }));

      const analytics = buildCustomFormAutoAnalytics(fields, parsedSubs);
      const mapAcc = new Map<string, { id: string; name: string; lat: number; lng: number; value: number; count: number }>();

      for (const s of filtered) {
        const lat = s.gps_lat !== null ? Number(s.gps_lat) : s.v_lat !== null ? Number(s.v_lat) : null;
        const lng = s.gps_lng !== null ? Number(s.gps_lng) : s.v_lng !== null ? Number(s.v_lng) : null;
        if (lat !== null && lng !== null) {
          const key = String(s.village_id || s.id);
          const curr = mapAcc.get(key) ?? {
            id: key,
            name: s.village_name ? String(s.village_name) : 'Field Location',
            lat,
            lng,
            value: 0,
            count: 0,
          };
          curr.value += Number(s.beneficiary_count ?? 0);
          curr.count += 1;
          mapAcc.set(key, curr);
        }
      }

      const dynamicCols = fields.slice(0, 4).map((f) => f.label);
      const columns = ['Date', 'Village', 'Taluka', 'Submitted By', 'Status', 'Beneficiaries', ...dynamicCols];

      res.json({
        reportKey,
        module: 'CUSTOM_FORM',
        title: String(formRow.title),
        kpis: [
          { label: 'Total Submissions', value: String(analytics.totalSubmissions) },
          { label: 'Approved Records', value: String(analytics.approvedCount) },
          { label: 'Total Beneficiaries', value: analytics.totalBeneficiaries.toLocaleString('en-IN') },
          { label: analytics.primaryMetricLabel, value: analytics.primaryMetricSum.toLocaleString('en-IN') },
        ],
        columns,
        rows: filtered.map((s) => {
          const dj = JSON.parse(String(s.data_json || '{}')) as Record<string, unknown>;
          const row: Record<string, unknown> = {
            Date: String(s.collected_at).slice(0, 10),
            Village: s.village_name ? String(s.village_name) : '—',
            Taluka: s.taluka_name ? String(s.taluka_name) : '—',
            'Submitted By': String(s.submitted_by_name),
            Status: String(s.status),
            Beneficiaries: Number(s.beneficiary_count ?? 0),
          };
          for (const f of fields.slice(0, 4)) {
            const val = dj[f.fieldKey];
            row[f.label] = typeof val === 'boolean' ? (val ? 'Yes' : 'No') : val ?? '—';
          }
          return row;
        }),
        analyzedSummaryRows: analytics.geographySeries.map((g) => ({
          Village: g.name,
          Submissions: g.submissions,
          Beneficiaries: g.beneficiaries,
        })),
        charts: {
          trendLabel: 'Monthly Submission & Beneficiary Trend',
          trend: analytics.trendSeries.map((t) => ({ label: t.month, value: t.beneficiaries, secondary: t.submissions })),
          breakdownLabel: analytics.categoryBreakdown
            ? `Split by ${analytics.categoryBreakdown.fieldLabel}`
            : 'Village Beneficiary Distribution',
          breakdown: analytics.categoryBreakdown
            ? analytics.categoryBreakdown.items
            : analytics.geographySeries.map((g) => ({ name: g.name, value: g.beneficiaries })),
        },
        mapPoints: Array.from(mapAcc.values()).map((p) => ({
          ...p,
          metricLabel: `${p.value.toLocaleString('en-IN')} beneficiaries (${p.count} records)`,
        })),
      });
      return;
    }

    // --- MODULE 1: PROJECTS, TARGETS & DAILY ACTIVITIES REPORT ---
    const rows = db
      .prepare(
        `SELECT e.*, t.title AS target_title, t.unit AS target_unit, t.level AS target_level,
                p.code AS project_code, p.name AS project_name,
                a.name AS activity_name,
                d.name AS district_name, tk.name AS taluka_name,
                v.name AS village_name, v.latitude AS v_lat, v.longitude AS v_lng,
                u.full_name AS submitted_by_name
         FROM daily_activity_entries e
         JOIN targets t ON t.id = e.target_id
         JOIN projects p ON p.id = e.project_id
         LEFT JOIN activities a ON a.id = e.activity_id
         LEFT JOIN districts d ON d.id = e.district_id
         LEFT JOIN talukas tk ON tk.id = e.taluka_id
         LEFT JOIN villages v ON v.id = e.village_id
         JOIN users u ON u.id = e.submitted_by_id
         WHERE e.organization_id = ?
         ORDER BY e.activity_date DESC`
      )
      .all(orgId) as Record<string, unknown>[];

    const filtered = rows.filter((r) => {
      if (!scope.unrestricted) {
        if (!scope.projectIds.includes(String(r.project_id))) return false;
        if (r.village_id && !scope.villageIds.includes(String(r.village_id))) return false;
      }
      if (q.projectId !== 'ALL' && String(r.project_id) !== q.projectId) return false;
      if (q.targetId !== 'ALL' && String(r.target_id) !== q.targetId) return false;
      if (q.districtId !== 'ALL' && String(r.district_id ?? '') !== q.districtId) return false;
      if (q.talukaId !== 'ALL' && String(r.taluka_id ?? '') !== q.talukaId) return false;
      if (q.villageId !== 'ALL' && String(r.village_id ?? '') !== q.villageId) return false;
      if (q.userId !== 'ALL' && String(r.submitted_by_id) !== q.userId) return false;
      if (q.startDate && String(r.activity_date) < q.startDate) return false;
      if (q.endDate && String(r.activity_date) > q.endDate) return false;
      return true;
    });

    const totalAchieved = filtered.reduce((acc, r) => acc + Number(r.achieved_qty ?? 0), 0);
    const totalBen = filtered.reduce((acc, r) => acc + Number(r.beneficiaries_count ?? 0), 0);
    const warnedCount = filtered.filter((r) => Boolean(r.exceeded_target_warning)).length;

    const monthMap = new Map<string, number>();
    const indicatorMap = new Map<string, { title: string; target: number; achieved: number; beneficiaries: number }>();
    const mapAcc = new Map<string, { id: string; name: string; lat: number; lng: number; value: number; count: number }>();

    for (const r of filtered) {
      const m = String(r.activity_date).slice(0, 7);
      monthMap.set(m, (monthMap.get(m) ?? 0) + Number(r.beneficiaries_count ?? 0));

      const tid = String(r.target_id);
      const currInd = indicatorMap.get(tid) ?? {
        title: String(r.target_title),
        target: Number(r.target_qty ?? 0),
        achieved: 0,
        beneficiaries: 0,
      };
      currInd.achieved += Number(r.achieved_qty ?? 0);
      currInd.beneficiaries += Number(r.beneficiaries_count ?? 0);
      indicatorMap.set(tid, currInd);

      const lat = r.gps_lat !== null ? Number(r.gps_lat) : r.v_lat !== null ? Number(r.v_lat) : null;
      const lng = r.gps_lng !== null ? Number(r.gps_lng) : r.v_lng !== null ? Number(r.v_lng) : null;
      if (lat !== null && lng !== null) {
        const key = String(r.village_id || r.id);
        const currMap = mapAcc.get(key) ?? {
          id: key,
          name: r.village_name ? String(r.village_name) : 'Field Site',
          lat,
          lng,
          value: 0,
          count: 0,
        };
        currMap.value += Number(r.beneficiaries_count ?? 0);
        currMap.count += 1;
        mapAcc.set(key, currMap);
      }
    }

    res.json({
      reportKey,
      module: 'MODULE_1',
      title: 'Projects, Targets & Daily Field Progress',
      kpis: [
        { label: 'Activity Logs', value: String(filtered.length) },
        { label: 'Total Achieved Qty', value: totalAchieved.toLocaleString('en-IN') },
        { label: 'Beneficiaries Reached', value: totalBen.toLocaleString('en-IN') },
        { label: 'Over-Target Alerts', value: String(warnedCount) },
      ],
      columns: [
        'Date',
        'Mode',
        'Indicator',
        'Project',
        'Village',
        'District',
        'Achieved',
        'Target',
        'Beneficiaries',
        'Staff',
        'Status',
      ],
      rows: filtered.map((r) => ({
        Date: String(r.activity_date),
        Mode: String(r.entry_mode),
        Indicator: String(r.target_title),
        Project: `${r.project_code} — ${r.project_name}`,
        Village: r.village_name ? String(r.village_name) : '—',
        District: r.district_name ? String(r.district_name) : '—',
        Achieved: `${Number(r.achieved_qty)} ${String(r.target_unit ?? '')}`.trim(),
        Target: `${Number(r.target_qty)} ${String(r.target_unit ?? '')}`.trim(),
        Beneficiaries: Number(r.beneficiaries_count ?? 0),
        Staff: String(r.submitted_by_name),
        Status: String(r.status),
      })),
      analyzedSummaryRows: Array.from(indicatorMap.values()).map((i) => ({
        Indicator: i.title,
        Target: i.target,
        Achieved: i.achieved,
        'Attainment (%)': i.target > 0 ? Math.round((i.achieved / i.target) * 1000) / 10 : 0,
        Beneficiaries: i.beneficiaries,
      })),
      charts: {
        trendLabel: 'Monthly Beneficiaries Reached',
        trend: Array.from(monthMap.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([label, value]) => ({ label, value })),
        breakdownLabel: 'Beneficiaries by Indicator',
        breakdown: Array.from(indicatorMap.values()).map((i) => ({
          name: i.title.slice(0, 26),
          value: i.beneficiaries,
        })),
      },
      mapPoints: Array.from(mapAcc.values()).map((p) => ({
        ...p,
        metricLabel: `${p.value.toLocaleString('en-IN')} beneficiaries (${p.count} activities)`,
      })),
    });
  });

  apiRouter.post('/reports/analyze-dataset', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId;
    if (!orgId) {
      res.status(400).json({ error: 'Organization context required' });
      return;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      res.status(503).json({
        error:
          'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets to generate AI analytical summaries.',
      });
      return;
    }

    const { reportTitle, kpis, summaryRows, sampleRows, filters, language } = req.body ?? {};
    if (!reportTitle) {
      res.status(400).json({ error: 'Report title and dataset are required.' });
      return;
    }

    const langInstruction =
      language === 'mr'
        ? 'Write the entire analytical summary in clear, professional Marathi (मराठी) with clean headings and bullet points.'
        : 'Write the analytical summary in clear, executive English.';

    const prompt = `You are a Principal NGO Monitoring, Evaluation & Finance Analyst reviewing the report "${String(reportTitle)}".
${langInstruction}

LIVE FILTERED DATASET:
- Filters: ${JSON.stringify(filters ?? {})}
- Key KPIs: ${JSON.stringify(kpis ?? [])}
- Aggregated Summary Table: ${JSON.stringify((summaryRows ?? []).slice(0, 20))}
- Recent Sample Records (up to 15): ${JSON.stringify((sampleRows ?? []).slice(0, 15))}

Produce a concise, actionable multi-section Markdown analytical summary covering ALL 5 headings:
## 1. Key Trends
## 2. Gaps vs Target / Budget
## 3. Top & Bottom Performers
## 4. Anomalies & Data Quality Alerts
## 5. Actionable Recommendations (Next 30 Days)
Cite only real numbers from the dataset above.`;

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const candidateModels: { model: string; config?: Record<string, unknown> }[] = [
        { model: 'gemini-3.1-flash-lite' },
        { model: 'gemini-4-hydrogen', config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } },
      ];
      let markdown = '';
      let lastErr: unknown = null;
      const startedAt = Date.now();
      for (let attempt = 0; attempt < 2 && !markdown; attempt++) {
        if (attempt > 0) {
          if (Date.now() - startedAt > 11000) break;
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        for (const candidate of candidateModels) {
          if (Date.now() - startedAt > 19000) break;
          try {
            const response = await ai.models.generateContent({
              model: candidate.model,
              contents: prompt,
              config: {
                ...(candidate.config ?? {}),
                abortSignal: AbortSignal.timeout(9500),
              },
            });
            if (response.text?.trim()) {
              markdown = response.text.trim();
              break;
            }
          } catch (err) {
            lastErr = err;
            const msg = err instanceof Error ? err.message : String(err);
            const errName = err instanceof Error ? err.name : '';
            const retryable =
              errName === 'TimeoutError' ||
              errName === 'AbortError' ||
              msg.includes('aborted') ||
              msg.includes('timeout') ||
              msg.includes('503') ||
              msg.includes('UNAVAILABLE') ||
              msg.includes('high demand') ||
              msg.includes('429') ||
              msg.includes('RESOURCE_EXHAUSTED') ||
              msg.includes('quota');
            if (!retryable) {
              throw err;
            }
          }
        }
      }

      if (!markdown) {
        if (lastErr) throw lastErr;
        res.status(502).json({ error: 'AI service returned an empty summary.' });
        return;
      }

      res.json({ markdown });
    } catch (err) {
      console.error('Analyze dataset AI error:', err);
      const rawMsg = err instanceof Error ? err.message : 'AI summary generation failed';
      const errName = err instanceof Error ? err.name : '';
      let friendlyMsg = 'AI summary generation failed. Please retry in a few seconds.';
      let statusCode = 502;
      if (rawMsg.includes('429') || rawMsg.includes('RESOURCE_EXHAUSTED') || rawMsg.includes('quota')) {
        statusCode = 429;
        friendlyMsg =
          'Gemini API quota limit reached for the current key. Please retry shortly or select a billing-enabled API key in Settings > Secrets.';
      } else if (rawMsg.includes('403') || rawMsg.includes('PERMISSION_DENIED') || rawMsg.includes('API_KEY_INVALID')) {
        statusCode = 403;
        friendlyMsg =
          'Gemini API key is missing permissions or invalid. Please check your key in Settings > Secrets.';
      } else if (
        errName === 'TimeoutError' ||
        errName === 'AbortError' ||
        rawMsg.includes('aborted') ||
        rawMsg.includes('timeout') ||
        rawMsg.includes('high demand') ||
        rawMsg.includes('UNAVAILABLE') ||
        rawMsg.includes('503')
      ) {
        statusCode = 503;
        friendlyMsg = 'Gemini AI is temporarily experiencing high demand. Please retry in a few seconds.';
      }
      res.status(statusCode).json({ error: friendlyMsg });
    }
  });

  // --- SCHEDULED EMAIL REPORTS ---

  apiRouter.get('/reports/schedules', requireAuth, (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId;
    if (!orgId) {
      res.json({ schedules: [] });
      return;
    }
    const rows = db
      .prepare(
        `SELECT s.*, u.full_name AS created_by_name
         FROM scheduled_reports s
         JOIN users u ON u.id = s.created_by_id
         WHERE s.organization_id = ?
         ORDER BY s.created_at DESC`
      )
      .all(orgId) as Record<string, unknown>[];

    res.json({
      schedules: rows.map((r) => ({
        id: String(r.id),
        organizationId: String(r.organization_id),
        reportKey: String(r.report_key),
        reportTitle: String(r.report_title),
        frequency: String(r.frequency),
        recipients: JSON.parse(String(r.recipients_json || '[]')),
        format: String(r.format),
        filtersJson: JSON.parse(String(r.filters_json || '{}')),
        isActive: Boolean(r.is_active),
        createdByName: String(r.created_by_name),
        nextRunAt: String(r.next_run_at),
        createdAt: String(r.created_at),
      })),
    });
  });

  apiRouter.post('/reports/schedules', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const b = req.body ?? {};
    const reportKey = String(b.reportKey ?? '').trim();
    const reportTitle = String(b.reportTitle ?? '').trim();
    const frequency = ['DAILY', 'WEEKLY', 'MONTHLY'].includes(String(b.frequency))
      ? (String(b.frequency) as 'DAILY' | 'WEEKLY' | 'MONTHLY')
      : 'WEEKLY';
    const format = ['EXCEL', 'CSV', 'PDF'].includes(String(b.format)) ? String(b.format) : 'EXCEL';
    const rawRecipients: string[] = Array.isArray(b.recipients)
      ? b.recipients
      : String(b.recipients ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const validEmails = rawRecipients.filter((e) => emailRegex.test(e));

    if (!reportKey || !reportTitle || validEmails.length === 0) {
      res.status(400).json({ error: 'Report selection and at least one valid recipient email are required.' });
      return;
    }
    if (reportKey === 'module2_finance' && !FINANCE_ROLES.includes(user.role)) {
      res.status(403).json({ error: 'Forbidden: Cannot schedule restricted finance reports.' });
      return;
    }

    const id = uid('sch');
    const now = new Date().toISOString();
    const nextRunAt = computeNextRunIso(frequency);
    db.prepare(
      `INSERT INTO scheduled_reports (id, organization_id, report_key, report_title, frequency, recipients_json, format, filters_json, is_active, created_by_id, next_run_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
    ).run(
      id,
      orgId,
      reportKey,
      reportTitle,
      frequency,
      JSON.stringify(validEmails),
      format,
      JSON.stringify(b.filters ?? {}),
      user.id,
      nextRunAt,
      now
    );

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'REPORT_SCHEDULED', 'ScheduledReport', ?, ?, ?)`
    ).run(uid('aud'), orgId, user.id, id, JSON.stringify({ reportKey, frequency, recipients: validEmails }), now);

    res.status(201).json({ id, nextRunAt });
  });

  apiRouter.delete('/reports/schedules/:id', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const orgId = user.organizationId!;
    const { id } = req.params;
    const result = db
      .prepare(`DELETE FROM scheduled_reports WHERE id = ? AND organization_id = ?`)
      .run(id, orgId);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Schedule not found' });
      return;
    }
    res.json({ ok: true });
  });

  // --- AUDIT LOGS (LEADERSHIP) ---

  apiRouter.get('/audit-logs', requireRole(LEADERSHIP_ROLES), (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const rows = db
      .prepare(
        `SELECT a.*, u.full_name AS actor_name
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_id
         WHERE a.organization_id = ?
         ORDER BY a.created_at DESC
         LIMIT 50`
      )
      .all(orgId);
    res.json({ logs: rows });
  });
}

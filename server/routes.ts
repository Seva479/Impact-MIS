import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  clearSessionCookie,
  createAuthMiddlewares,
  hashPassword,
  parseSessionCookie,
  renewSessionToken,
  revokeSessionToken,
  setSessionCookie,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
  type AuthedRequest,
} from './auth.ts';
import {
  assertStaffAreaAccess,
  db,
  ensureSuperAdminGoogleAccount,
  getUserScopeFilter,
  loadActiveUserById,
  seedDatabaseIfEmpty,
  uid,
} from './db.ts';
import { registerDynamicModuleRoutes } from './dynamicRoutes.ts';
import {
  exportOrganizationBackup,
  exportWorkspaceChunks,
  restoreOrganizationBackup,
  restoreWorkspaceChunks,
} from './cloudBackup.ts';
import { requireAuth as requireFirebaseAuth, type AuthRequest } from '../src/middleware/auth.ts';
import { isCloudSqlEnabled } from '../src/db/index.ts';
import {
  getOrCreateCloudUser,
  listFinanceEntriesFromPg,
  listUcBudgetHeadsFromPg,
  loadWorkspaceSnapshotFromPg,
  saveWorkspaceSnapshotToPg,
} from '../src/db/cloudStore.ts';
import {
  buildExcelTemplate,
  computeTargetAttainment,
  evaluateWidgetValue,
  getSubordinateIds,
  groupWidgetValues,
  parseExcelBufferToFields,
  validateBulkRows,
  wouldCreateHierarchyCycle,
} from '../src/utils/misLogic.ts';
import {
  FINANCE_ROLES,
  LEADERSHIP_ROLES,
  type AuthUser,
  type FormField,
  type SystemRole,
} from '../src/types/mis.ts';

seedDatabaseIfEmpty();

const { requireAuth, requireRole, requireFinanceAccess } =
  createAuthMiddlewares(loadActiveUserById);

export const apiRouter = express.Router();

let pgHydrationPromise: Promise<void> | null = null;
let pgHydratedOnce = false;
let pgSyncTimer: ReturnType<typeof setTimeout> | null = null;
let pgLastSavedOperationalRows = 0;
let pgPendingAllowShrink = false;
let pgFlushInFlight: Promise<void> | null = null;

function countOperationalRowsInChunks(
  chunks: Array<{ tableName?: string; rows?: unknown[]; rowCount?: number }>
): number {
  let count = 0;
  for (const chunk of chunks) {
    const tbl = String(chunk?.tableName ?? '');
    if (!tbl || tbl === 'organizations' || tbl === 'users') continue;
    const rowsLen = Array.isArray(chunk.rows) ? chunk.rows.length : Number(chunk.rowCount ?? 0);
    if (Number.isFinite(rowsLen) && rowsLen > 0) {
      count += rowsLen;
    }
  }
  return count;
}

export async function flushCloudSqlSnapshotNow(
  options: { allowShrink?: boolean } = {}
): Promise<void> {
  if (!isCloudSqlEnabled()) return;
  if (pgSyncTimer) {
    clearTimeout(pgSyncTimer);
    pgSyncTimer = null;
  }
  const allowShrink = Boolean(options.allowShrink || pgPendingAllowShrink);
  pgPendingAllowShrink = false;

  const runFlush = async () => {
    try {
      // Wait for initial Cloud SQL hydration before writing back so a cold container
      // NEVER overwrites existing Cloud SQL rows with an unhydrated SQLite snapshot.
      if (pgHydrationPromise) {
        await pgHydrationPromise;
      }
      // CRITICAL: The server's own Cloud SQL PostgreSQL database is the durable backing store
      // for SQLite across container restarts — it MUST persist ALL organizations
      // (including GOOGLE_DRIVE_ONLY NGOs). Only central Firebase Firestore export excludes them.
      const { chunks, totalRows } = exportWorkspaceChunks(db, {
        excludePrivateDriveOrgs: false,
      });
      if (chunks.length === 0) return;

      const operationalRows = countOperationalRowsInChunks(chunks);
      // SAFETY GUARD: Never overwrite a non-empty Cloud SQL snapshot with 0 operational rows
      // unless an explicit user DELETE operation just occurred.
      if (!allowShrink && pgLastSavedOperationalRows > 0 && operationalRows === 0) {
        console.warn(
          `[CloudSQL Guard] Refused to overwrite ${pgLastSavedOperationalRows} operational rows with empty snapshot.`
        );
        return;
      }

      await saveWorkspaceSnapshotToPg(JSON.stringify(chunks), totalRows);
      pgLastSavedOperationalRows = operationalRows;
    } catch (err) {
      console.error('Cloud SQL snapshot sync failed:', err);
    }
  };

  pgFlushInFlight = (pgFlushInFlight ?? Promise.resolve()).then(runFlush, runFlush);
  await pgFlushInFlight;
}

function scheduleCloudSqlSnapshotSync(
  options: { allowShrink?: boolean; immediate?: boolean } = {}
) {
  if (!isCloudSqlEnabled()) return;
  if (options.allowShrink) {
    pgPendingAllowShrink = true;
  }
  if (options.immediate) {
    void flushCloudSqlSnapshotNow({ allowShrink: options.allowShrink });
    return;
  }
  if (pgSyncTimer) {
    clearTimeout(pgSyncTimer);
  }
  pgSyncTimer = setTimeout(() => {
    pgSyncTimer = null;
    void flushCloudSqlSnapshotNow();
  }, 200);
}

// One-time startup hydration from Cloud SQL PostgreSQL before serving any API traffic
apiRouter.use(async (req, res, next) => {
  if (isCloudSqlEnabled() && !pgHydratedOnce) {
    if (!pgHydrationPromise) {
      pgHydratedOnce = true;
      pgHydrationPromise = (async () => {
        try {
          const snap = await loadWorkspaceSnapshotFromPg('primary');
          let remoteChunks: Array<{ tableName?: string; rows?: unknown[]; rowCount?: number }> = [];
          if (snap?.chunksJson) {
            const parsed = JSON.parse(snap.chunksJson);
            if (Array.isArray(parsed) && parsed.length > 0) {
              remoteChunks = parsed;
              pgLastSavedOperationalRows = countOperationalRowsInChunks(remoteChunks);
              restoreWorkspaceChunks(db, parsed);
            }
          }
          // If SQLite already has data (e.g. first sync after upgrading from GOOGLE_DRIVE_ONLY exclusion)
          // while Cloud SQL has fewer rows, immediately seed Cloud SQL so restarts never lose it!
          const localExport = exportWorkspaceChunks(db, { excludePrivateDriveOrgs: false });
          const localOpRows = countOperationalRowsInChunks(localExport.chunks);
          if (
            localExport.chunks.length > 0 &&
            (remoteChunks.length === 0 || localOpRows > pgLastSavedOperationalRows)
          ) {
            await saveWorkspaceSnapshotToPg(JSON.stringify(localExport.chunks), localExport.totalRows);
            pgLastSavedOperationalRows = localOpRows;
          }
        } catch (err) {
          console.error('Lazy Cloud SQL hydration skipped:', err);
        }
      })();
    }
    await pgHydrationPromise;
  }

  const method = req.method.toUpperCase();
  if (
    isCloudSqlEnabled() &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
    !req.path.startsWith('/auth/login') &&
    !req.path.startsWith('/auth/logout') &&
    !req.path.startsWith('/auth/refresh') &&
    !req.path.startsWith('/auth/firebase-') &&
    !req.path.startsWith('/cloudsql/')
  ) {
    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 400) {
        const isDeleteOp = method === 'DELETE' || req.path.endsWith('/bulk-delete');
        scheduleCloudSqlSnapshotSync({ allowShrink: isDeleteOp });
      }
    });
  }

  next();
});

function isValidUrl(val: string | null | undefined): boolean {
  if (!val) return true;
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
const MAX_MEDIA_BYTES = 2 * 1024 * 1024; // 2 MB

function detectRasterImageExt(buf: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg';
  }
  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

function saveValidatedBrandingImage(
  dataUrl: string,
  kind: 'logo' | 'photo'
): { url: string } | { error: string } {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  if (!match) {
    return { error: 'Only PNG, JPG, and WebP images are supported.' };
  }

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0) {
    return { error: 'Uploaded image file is empty.' };
  }
  if (buffer.length > MAX_MEDIA_BYTES) {
    return { error: 'Image size must be 2 MB or less.' };
  }

  const detectedExt = detectRasterImageExt(buffer);
  if (!detectedExt) {
    return { error: 'Invalid or corrupted image file. Please upload a valid PNG, JPG, or WebP.' };
  }

  const fileName = `${kind}_${crypto.randomUUID()}.${detectedExt}`;
  const targetPath = path.resolve(UPLOADS_DIR, fileName);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    return { error: 'Invalid storage path.' };
  }

  fs.writeFileSync(targetPath, buffer);
  return { url: `/api/uploads/${fileName}` };
}

function safeRemoveBrandingImage(url: string | null | undefined) {
  if (!url) return;
  const match = /^\/api\/uploads\/((?:logo|photo)_[0-9a-f-]+\.(?:png|jpg|webp))$/.exec(url);
  if (!match) return;
  const targetPath = path.resolve(UPLOADS_DIR, match[1]);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) return;
  try {
    if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
  } catch {
    // ignore cleanup error
  }
}

apiRouter.get('/uploads/:filename', (req, res) => {
  const filename = String(req.params.filename ?? '');
  const match = /^((?:logo|photo|field_photo|bill)_[0-9a-f-]+\.(png|jpg|webp|pdf))$/.exec(filename);
  if (!match) {
    res.status(404).end();
    return;
  }
  const targetPath = path.resolve(UPLOADS_DIR, match[1]);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(targetPath)) {
    res.status(404).end();
    return;
  }
  const ext = match[2];
  const contentType =
    ext === 'png'
      ? 'image/png'
      : ext === 'webp'
        ? 'image/webp'
        : ext === 'pdf'
          ? 'application/pdf'
          : 'image/jpeg';
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.sendFile(targetPath);
});

// ==========================================
// 1. AUTHENTICATION
// ==========================================

apiRouter.post('/auth/login', (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const rawPassword = String(req.body?.password ?? '');
  const trimmedPassword = rawPassword.trim();

  if (!email || !trimmedPassword) {
    res.status(400).json({ error: 'Email and password are required' });
    return;
  }

  const row = db
    .prepare(
      `SELECT u.*, o.status AS org_status
       FROM users u
       LEFT JOIN organizations o ON o.id = u.organization_id
       WHERE LOWER(TRIM(u.email)) = ?`
    )
    .get(email) as Record<string, unknown> | undefined;

  if (!row) {
    // Check global state (no per-email info leaked) to detect a fresh Render Free Tier restart before cloud restore
    const ngoUserCount = Number(
      (
        db
          .prepare(`SELECT COUNT(*) AS c FROM users WHERE role != 'SUPER_ADMIN'`)
          .get() as { c?: number } | undefined
      )?.c ?? 0
    );
    if (ngoUserCount === 0) {
      res.status(503).json({
        error:
          'The server recently restarted and NGO accounts are awaiting automatic cloud restore. Please ask the Super Admin to sign in once with Google to restore all NGO accounts and data.',
      });
      return;
    }
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  if (String(row.role) === 'SUPER_ADMIN') {
    res.status(403).json({
      error: 'Super Admin accounts must sign in using Google Sign-In.',
    });
    return;
  }

  const storedHash = String(row.password_hash ?? '');
  const passwordMatches =
    verifyPassword(rawPassword, storedHash) ||
    (trimmedPassword !== rawPassword && verifyPassword(trimmedPassword, storedHash));

  if (!passwordMatches) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  if (!row.is_active) {
    res.status(403).json({
      error: 'Your account is currently deactivated. Please contact your NGO Administrator.',
    });
    return;
  }

  if (row.organization_id && row.org_status !== 'ACTIVE') {
    res.status(403).json({
      error: 'Your NGO workspace is currently suspended or pending activation.',
    });
    return;
  }

  const user = loadActiveUserById(String(row.id));
  if (!user) {
    res.status(401).json({ error: 'Account unavailable' });
    return;
  }

  const token = signSessionToken(user);
  setSessionCookie(req, res, token);
  res.json({ token, user });
});

async function verifyGoogleIdentityForSuperAdmin(
  googleAccessToken: string,
  firebaseIdToken: string
): Promise<{ email: string; name?: string } | { error: string; status: number }> {
  let lastError = 'Google token verification failed. Please sign in again.';

  // 1. Try Google OAuth userinfo verification when accessToken is provided
  if (googleAccessToken) {
    try {
      const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${googleAccessToken}` },
      });
      if (infoRes.ok) {
        const profile = (await infoRes.json()) as {
          email?: string;
          email_verified?: boolean;
          name?: string;
        };
        const email = String(profile.email ?? '').trim().toLowerCase();
        if (email && profile.email_verified === true) {
          return { email, name: profile.name };
        }
        lastError = 'Verified Google email address is required for Super Admin access.';
      }
    } catch (err) {
      console.warn('Google userinfo check failed, attempting Firebase ID token fallback:', err);
    }
  }

  // 2. Verify Firebase Auth ID token via Google Identity Toolkit
  if (firebaseIdToken) {
    const apiKey = readFirebaseWebApiKey();
    if (apiKey) {
      try {
        const verifyRes = await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken: firebaseIdToken }),
          }
        );
        if (verifyRes.ok) {
          const body = (await verifyRes.json()) as {
            users?: Array<{ email?: string; emailVerified?: boolean; displayName?: string }>;
          };
          const fbUser = body.users?.[0];
          const email = String(fbUser?.email ?? '').trim().toLowerCase();
          if (email && fbUser?.emailVerified === true) {
            return { email, name: fbUser.displayName };
          }
          return {
            status: 403,
            error: 'Verified Google email address is required for Super Admin access.',
          };
        }
      } catch (err) {
        console.error('Firebase ID token verification error:', err);
      }
    }
  }

  return { status: 401, error: lastError };
}

apiRouter.post('/auth/google-super-admin', async (req, res) => {
  const authHeader = req.headers.authorization;
  const googleAccessToken =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : '';
  const firebaseIdToken = String(req.body?.idToken ?? '').trim();

  if (!googleAccessToken && !firebaseIdToken) {
    res.status(401).json({ error: 'Missing Google sign-in token' });
    return;
  }

  try {
    const identity = await verifyGoogleIdentityForSuperAdmin(googleAccessToken, firebaseIdToken);
    if ('error' in identity) {
      res.status(identity.status).json({ error: identity.error });
      return;
    }

    const { email, name } = identity;

    // Ensure configured Super Admin account is always present even after fresh container init
    ensureSuperAdminGoogleAccount();

    const row = db
      .prepare(
        `SELECT id, full_name FROM users WHERE LOWER(email) = ? AND role = 'SUPER_ADMIN' AND is_active = 1`
      )
      .get(email) as { id: string; full_name: string } | undefined;

    if (!row) {
      res.status(403).json({
        error: `Google account (${email}) is not authorized for Super Admin access.`,
      });
      return;
    }

    if (name && row.full_name === 'Platform Super Admin') {
      db.prepare(`UPDATE users SET full_name = ? WHERE id = ?`).run(
        String(name).trim(),
        row.id
      );
    }

    const user = loadActiveUserById(row.id);
    if (!user) {
      res.status(401).json({ error: 'Super Admin account unavailable' });
      return;
    }

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, NULL, ?, 'SUPER_ADMIN_GOOGLE_LOGIN', 'User', ?, ?, ?)`
    ).run(uid('aud'), user.id, user.id, JSON.stringify({ email }), new Date().toISOString());

    const token = signSessionToken(user);
    setSessionCookie(req, res, token);
    res.json({ token, user });
  } catch (err) {
    console.error('Google Super Admin auth error:', err);
    res.status(502).json({ error: 'Unable to verify Google Sign-In at this time.' });
  }
});

apiRouter.post(
  '/auth/impersonate',
  requireRole(['SUPER_ADMIN', 'NGO_ADMIN']),
  (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const targetUserId = String(req.body?.targetUserId ?? '').trim();

    if (!targetUserId) {
      res.status(400).json({ error: 'targetUserId is required' });
      return;
    }
    if (targetUserId === actor.id) {
      res.status(400).json({ error: 'You are already signed in as this account' });
      return;
    }

    const targetUser = loadActiveUserById(targetUserId);
    if (!targetUser) {
      res.status(404).json({ error: 'Target staff account is inactive or not found' });
      return;
    }

    if (targetUser.role === 'SUPER_ADMIN') {
      res.status(403).json({ error: 'Cannot impersonate a Super Admin account' });
      return;
    }

    if (
      actor.role === 'NGO_ADMIN' &&
      targetUser.organizationId !== actor.organizationId
    ) {
      res.status(403).json({
        error: 'Forbidden: You can only view staff accounts within your own NGO',
      });
      return;
    }

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'STAFF_IMPERSONATION_STARTED', 'User', ?, ?, ?)`
    ).run(
      uid('aud'),
      targetUser.organizationId,
      actor.id,
      targetUser.id,
      JSON.stringify({
        actorRole: actor.role,
        targetEmail: targetUser.email,
        targetRole: targetUser.role,
      }),
      new Date().toISOString()
    );

    const token = signSessionToken(targetUser);
    res.json({ token, user: targetUser });
  }
);

function readFirebaseWebApiKey(): string | null {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { apiKey?: unknown };
      if (typeof parsed.apiKey === 'string' && parsed.apiKey.trim()) {
        return parsed.apiKey.trim();
      }
    }
  } catch {
    // ignore config read error
  }
  const envKey = process.env.FIREBASE_WEB_API_KEY?.trim();
  return envKey || null;
}

apiRouter.post('/auth/firebase-super-admin-refresh', async (req, res) => {
  const authHeader = req.headers.authorization;
  const idToken =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : '';
  if (!idToken) {
    res.status(401).json({ error: 'Missing Firebase ID token' });
    return;
  }

  const apiKey = readFirebaseWebApiKey();
  if (!apiKey) {
    res.status(503).json({ error: 'Firebase verification is not configured on this server.' });
    return;
  }

  try {
    const verifyRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!verifyRes.ok) {
      res.status(401).json({ error: 'Firebase session verification failed' });
      return;
    }

    const body = (await verifyRes.json()) as {
      users?: Array<{ email?: string; emailVerified?: boolean; displayName?: string }>;
    };
    const fbUser = body.users?.[0];
    const email = String(fbUser?.email ?? '').trim().toLowerCase();
    if (!email || fbUser?.emailVerified !== true) {
      res.status(403).json({ error: 'Verified Google email is required for Super Admin access.' });
      return;
    }

    const row = db
      .prepare(
        `SELECT id FROM users WHERE LOWER(email) = ? AND role = 'SUPER_ADMIN' AND is_active = 1`
      )
      .get(email) as { id: string } | undefined;

    if (!row) {
      res.status(403).json({ error: 'Google account is not authorized for Super Admin access.' });
      return;
    }

    const user = loadActiveUserById(row.id);
    if (!user) {
      res.status(401).json({ error: 'Super Admin account unavailable' });
      return;
    }

    const token = signSessionToken(user);
    setSessionCookie(req, res, token);
    res.json({ token, user });
  } catch (err) {
    console.error('Firebase Super Admin session recovery error:', err);
    res.status(502).json({ error: 'Unable to refresh Google Super Admin session right now.' });
  }
});

// Silent session recovery for any active user (Super Admin or NGO Admin/Staff) with a verified Firebase Google session
apiRouter.post('/auth/firebase-session-refresh', async (req, res) => {
  const authHeader = req.headers.authorization;
  const idToken =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : '';
  if (!idToken) {
    res.status(401).json({ error: 'Missing Firebase ID token' });
    return;
  }

  const apiKey = readFirebaseWebApiKey();
  if (!apiKey) {
    res.status(503).json({ error: 'Firebase verification is not configured on this server.' });
    return;
  }

  try {
    const verifyRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!verifyRes.ok) {
      res.status(401).json({ error: 'Firebase session verification failed' });
      return;
    }

    const body = (await verifyRes.json()) as {
      users?: Array<{ email?: string; emailVerified?: boolean }>;
    };
    const fbUser = body.users?.[0];
    const email = String(fbUser?.email ?? '').trim().toLowerCase();
    if (!email || fbUser?.emailVerified !== true) {
      res.status(403).json({ error: 'Verified Google email is required.' });
      return;
    }

    ensureSuperAdminGoogleAccount();

    const row = db
      .prepare(
        `SELECT u.id, u.organization_id, o.status AS org_status
         FROM users u
         LEFT JOIN organizations o ON o.id = u.organization_id
         WHERE LOWER(TRIM(u.email)) = ? AND u.is_active = 1
         ORDER BY CASE WHEN u.role = 'SUPER_ADMIN' THEN 0 ELSE 1 END
         LIMIT 1`
      )
      .get(email) as { id: string; organization_id: string | null; org_status: string | null } | undefined;

    if (!row || (row.organization_id && row.org_status !== 'ACTIVE')) {
      res.status(403).json({ error: 'No active account matches this verified Google email.' });
      return;
    }

    const user = loadActiveUserById(row.id);
    if (!user) {
      res.status(401).json({ error: 'Account unavailable' });
      return;
    }

    const token = signSessionToken(user);
    setSessionCookie(req, res, token);
    res.json({ token, user });
  } catch (err) {
    console.error('Firebase session recovery error:', err);
    res.status(502).json({ error: 'Unable to refresh session right now.' });
  }
});

apiRouter.get('/auth/session', (req, res) => {
  const header = req.headers.authorization;
  const cookieToken = parseSessionCookie(req);
  let token =
    header && header.startsWith('Bearer ')
      ? header.slice('Bearer '.length).trim()
      : cookieToken;
  let viaCookie = !(header && header.startsWith('Bearer '));

  if (!token) {
    res.json({ authenticated: false, user: null });
    return;
  }

  let payload = verifySessionToken(token);
  if (!payload && !viaCookie && cookieToken && cookieToken !== token) {
    payload = verifySessionToken(cookieToken);
    if (payload) {
      token = cookieToken;
      viaCookie = true;
    }
  }

  if (!payload) {
    clearSessionCookie(req, res);
    res.json({ authenticated: false, user: null });
    return;
  }

  const user = loadActiveUserById(payload.userId);
  if (!user) {
    clearSessionCookie(req, res);
    res.json({ authenticated: false, user: null });
    return;
  }

  // Slide & rotate session + cookie forward 365 days so active users never expire
  const freshToken = renewSessionToken(req, res, user, token, payload, { viaCookie });
  res.json({ authenticated: true, user, token: freshToken });
});

apiRouter.post('/auth/refresh', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const token = req.authToken!;
  const payload = req.authPayload!;
  const freshToken = renewSessionToken(req, res, user, token, payload, {
    viaCookie: true,
  });
  res.json({ ok: true, user, token: freshToken });
});

apiRouter.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ user: req.authUser });
});

apiRouter.post('/auth/logout', async (req, res) => {
  // Flush any pending workspace mutations to Cloud SQL BEFORE ending the session
  // (logout NEVER deletes user data; it only clears auth tokens/cookies)
  if (isCloudSqlEnabled()) {
    await Promise.race([
      flushCloudSqlSnapshotNow({ allowShrink: false }),
      new Promise<void>((resolve) => setTimeout(resolve, 2000)),
    ]);
  }
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    revokeSessionToken(header.slice('Bearer '.length).trim());
  }
  const cookieToken = parseSessionCookie(req);
  if (cookieToken) {
    revokeSessionToken(cookieToken);
  }
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

// ==========================================
// 2. SUPER ADMIN — MULTI-NGO TENANTS
// ==========================================

apiRouter.get(
  '/tenants',
  requireRole(['SUPER_ADMIN']),
  (req: AuthedRequest, res) => {
    const search = String(req.query.search ?? '').trim().toLowerCase();
    const status = String(req.query.status ?? 'ALL');

    const rows = db
      .prepare(
        `SELECT o.*,
          (SELECT COUNT(*) FROM users u WHERE u.organization_id = o.id) AS user_count,
          (SELECT COUNT(*) FROM projects p WHERE p.organization_id = o.id) AS project_count,
          (SELECT COUNT(*) FROM form_submissions s WHERE s.organization_id = o.id) AS submission_count
         FROM organizations o
         ORDER BY o.created_at DESC`
      )
      .all() as Record<string, unknown>[];

    const organizations = rows
      .filter((r) => {
        if (status !== 'ALL' && r.status !== status) return false;
        if (!search) return true;
        return (
          String(r.name).toLowerCase().includes(search) ||
          String(r.slug).toLowerCase().includes(search) ||
          String(r.email).toLowerCase().includes(search)
        );
      })
      .map((r) => ({
        id: String(r.id),
        name: String(r.name),
        slug: String(r.slug),
        registrationNumber: r.registration_number ? String(r.registration_number) : null,
        email: String(r.email),
        phone: r.phone ? String(r.phone) : null,
        district: r.district ? String(r.district) : null,
        state: r.state ? String(r.state) : null,
        country: String(r.country),
        mission: r.mission ? String(r.mission) : null,
        status: String(r.status),
        subscriptionTier: String(r.subscription_tier),
        createdAt: String(r.created_at),
        userCount: Number(r.user_count ?? 0),
        projectCount: Number(r.project_count ?? 0),
        submissionCount: Number(r.submission_count ?? 0),
      }));

    res.json({ organizations });
  }
);

apiRouter.post(
  '/tenants',
  requireRole(['SUPER_ADMIN']),
  (req: AuthedRequest, res) => {
    const b = req.body ?? {};
    const name = String(b.name ?? '').trim();
    const slug = String(b.slug ?? '').trim().toLowerCase();
    const email = String(b.email ?? '').trim().toLowerCase();
    const adminFullName = String(b.adminFullName ?? '').trim();
    const adminEmail = String(b.adminEmail ?? '').trim().toLowerCase();
    const adminPassword = String(b.adminPassword ?? '');

    if (name.length < 2 || !/^[a-z0-9-]+$/.test(slug) || !email.includes('@')) {
      res.status(400).json({ error: 'Valid NGO name, lowercase slug, and official email are required' });
      return;
    }
    if (adminFullName.length < 2 || !adminEmail.includes('@') || adminPassword.length < 8) {
      res.status(400).json({ error: 'Valid NGO Admin name, email, and 8+ character password are required' });
      return;
    }

    const requestedId = String(b.id ?? '').trim();
    const orgId =
      requestedId && /^[a-zA-Z0-9_-]{3,128}$/.test(requestedId) ? requestedId : uid('org');
    const cleanAdminPassword = adminPassword.trim();
    if (cleanAdminPassword.length < 8) {
      res.status(400).json({ error: 'Initial Admin Password must be at least 8 characters long' });
      return;
    }

    const dupSlug = db
      .prepare(`SELECT id FROM organizations WHERE slug = ? AND id != ?`)
      .get(slug, orgId);
    if (dupSlug) {
      res.status(409).json({ error: 'An NGO with this workspace slug already exists' });
      return;
    }

    const existingEmailUser = db
      .prepare(`SELECT id, organization_id, password_hash FROM users WHERE LOWER(TRIM(email)) = ?`)
      .get(adminEmail) as { id: string; organization_id: string | null; password_hash: string } | undefined;

    // Allow upgrading a freshly synced locked placeholder for the same orgId (race-safe), otherwise block duplicates
    const canUpgradePlaceholder =
      Boolean(existingEmailUser) &&
      existingEmailUser!.organization_id === orgId &&
      String(existingEmailUser!.password_hash ?? '').startsWith('locked:');

    if (existingEmailUser && !canUpgradePlaceholder) {
      res.status(409).json({ error: 'A user with this admin email already exists' });
      return;
    }

    const adminId = canUpgradePlaceholder ? existingEmailUser!.id : uid('usr');
    const now = new Date().toISOString();
    const passwordHash = hashPassword(cleanAdminPassword);

    db.exec('BEGIN');
    try {
      const existingOrg = db
        .prepare(`SELECT id FROM organizations WHERE id = ?`)
        .get(orgId) as { id: string } | undefined;

      if (existingOrg) {
        db.prepare(
          `UPDATE organizations
           SET name = ?, slug = ?, registration_number = ?, email = ?, phone = ?,
               district = ?, state = ?, country = ?, mission = ?, status = 'ACTIVE', subscription_tier = ?
           WHERE id = ?`
        ).run(
          name,
          slug,
          b.registrationNumber ? String(b.registrationNumber).trim() : null,
          email,
          b.phone ? String(b.phone).trim() : null,
          b.district ? String(b.district).trim() : null,
          b.state ? String(b.state).trim() : null,
          String(b.country ?? 'India').trim() || 'India',
          b.mission ? String(b.mission).trim() : null,
          ['STARTER', 'STANDARD', 'ENTERPRISE'].includes(String(b.subscriptionTier))
            ? String(b.subscriptionTier)
            : 'STANDARD',
          orgId
        );
      } else {
        db.prepare(
          `INSERT INTO organizations (id, name, slug, registration_number, email, phone, district, state, country, mission, status, subscription_tier, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`
        ).run(
          orgId,
          name,
          slug,
          b.registrationNumber ? String(b.registrationNumber).trim() : null,
          email,
          b.phone ? String(b.phone).trim() : null,
          b.district ? String(b.district).trim() : null,
          b.state ? String(b.state).trim() : null,
          String(b.country ?? 'India').trim() || 'India',
          b.mission ? String(b.mission).trim() : null,
          ['STARTER', 'STANDARD', 'ENTERPRISE'].includes(String(b.subscriptionTier))
            ? String(b.subscriptionTier)
            : 'STANDARD',
          now
        );
      }

      if (canUpgradePlaceholder) {
        db.prepare(
          `UPDATE users
           SET password_hash = ?, full_name = ?, phone = ?, is_active = 1
           WHERE id = ?`
        ).run(
          passwordHash,
          adminFullName,
          b.adminPhone ? String(b.adminPhone).trim() : null,
          adminId
        );
      } else {
        db.prepare(
          `INSERT INTO users (id, organization_id, email, password_hash, full_name, phone, role, designation, is_reporting_officer, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'NGO_ADMIN', 'NGO Administrator', 1, 1, ?)`
        ).run(
          adminId,
          orgId,
          adminEmail,
          passwordHash,
          adminFullName,
          b.adminPhone ? String(b.adminPhone).trim() : null,
          now
        );
      }

      db.prepare(
        `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
         VALUES (?, ?, ?, 'NGO_CREATED', 'Organization', ?, ?, ?)`
      ).run(uid('aud'), orgId, req.authUser!.id, orgId, JSON.stringify({ name, slug, adminEmail }), now);

      db.exec('COMMIT');
      res.status(201).json({ id: orgId, name, slug, adminEmail });
    } catch (err) {
      db.exec('ROLLBACK');
      console.error('Tenant creation failed:', err);
      res.status(500).json({ error: 'Failed to create NGO tenant' });
    }
  }
);

apiRouter.post(
  '/tenants/sync-from-firestore',
  requireRole(['SUPER_ADMIN']),
  (req: AuthedRequest, res) => {
    const ngos = Array.isArray(req.body?.ngos) ? req.body.ngos.slice(0, 200) : [];
    if (ngos.length === 0) {
      res.json({ synced: 0 });
      return;
    }

    const now = new Date().toISOString();
    let synced = 0;

    db.exec('BEGIN');
    try {
      for (const raw of ngos) {
        const item = (raw ?? {}) as Record<string, unknown>;
        const id = String(item.id ?? '').trim();
        const name = String(item.name ?? '').trim();
        const slug = String(item.slug ?? '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/(^-|-$)/g, '');
        const email = String(item.email ?? '').trim().toLowerCase();
        if (!id || !/^[a-zA-Z0-9_-]{3,128}$/.test(id) || name.length < 2 || !slug || !email.includes('@')) {
          continue;
        }

        const status = item.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE';
        const tier = ['STARTER', 'STANDARD', 'ENTERPRISE'].includes(String(item.subscriptionTier))
          ? String(item.subscriptionTier)
          : 'STANDARD';
        const phone = item.phone ? String(item.phone).trim() : null;
        const district = item.district ? String(item.district).trim() : null;
        const state = item.state ? String(item.state).trim() : null;
        const mission = item.mission ? String(item.mission).trim() : null;
        const regNo = item.registrationNumber ? String(item.registrationNumber).trim() : null;

        const existingById = db
          .prepare(`SELECT id FROM organizations WHERE id = ?`)
          .get(id) as { id: string } | undefined;

        if (existingById) {
          db.prepare(
            `UPDATE organizations
             SET name = ?, registration_number = ?, email = ?, phone = ?,
                 district = ?, state = ?, mission = ?, status = ?, subscription_tier = ?
             WHERE id = ?`
          ).run(name, regNo, email, phone, district, state, mission, status, tier, id);
        } else {
          // Avoid unique slug clash if another org uses the same slug
          const slugTaken = db
            .prepare(`SELECT id FROM organizations WHERE slug = ?`)
            .get(slug) as { id: string } | undefined;
          const finalSlug = slugTaken ? `${slug}-${id.slice(-4).toLowerCase()}` : slug;

          db.prepare(
            `INSERT INTO organizations (id, name, slug, registration_number, email, phone, district, state, country, mission, status, subscription_tier, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'India', ?, ?, ?, ?)`
          ).run(id, name, finalSlug, regNo, email, phone, district, state, mission, status, tier, now);
          synced += 1;
        }

        // Ensure at least one NGO_ADMIN user exists in SQLite for Staff View / Impersonation / Credential Reset
        const adminEmail = String(item.adminEmail ?? email).trim().toLowerCase();
        const adminFullName = String(item.adminFullName ?? `${name} Admin`).trim() || `${name} Admin`;
        const hasAdmin = db
          .prepare(`SELECT id FROM users WHERE organization_id = ? AND role = 'NGO_ADMIN' LIMIT 1`)
          .get(id);

        if (!hasAdmin && adminEmail.includes('@')) {
          const emailTaken = db
            .prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
            .get(adminEmail);
          const effectiveEmail = emailTaken ? `admin+${id.slice(-6).toLowerCase()}@${adminEmail.split('@')[1]}` : adminEmail;
          // Marked with locked: prefix so cloud backup never overwrites real user passwords and Super Admin UI flags Reset Required
          const lockedHash = `locked:${hashPassword(crypto.randomBytes(32).toString('hex'))}`;
          db.prepare(
            `INSERT INTO users (id, organization_id, email, password_hash, full_name, phone, role, designation, is_reporting_officer, is_active, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'NGO_ADMIN', 'NGO Administrator', 1, 1, ?)`
          ).run(uid('usr'), id, effectiveEmail, lockedHash, adminFullName, phone, now);
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      console.error('Firestore tenant sync failed:', err);
      res.status(500).json({ error: 'Failed to synchronize NGO tenants from Firestore' });
      return;
    }

    res.json({ ok: true, synced });
  }
);

apiRouter.get(
  '/cloud-backup/export',
  requireRole(['SUPER_ADMIN']),
  (_req: AuthedRequest, res) => {
    try {
      // Keep GOOGLE_DRIVE_ONLY NGOs excluded from Super Admin's central Firebase Firestore export
      const { chunks, totalRows } = exportWorkspaceChunks(db, {
        excludePrivateDriveOrgs: true,
      });
      // Mirror the FULL workspace (all orgs) into the app's own durable Cloud SQL backing store
      if (isCloudSqlEnabled()) {
        scheduleCloudSqlSnapshotSync({ immediate: true });
      }
      res.json({
        ok: true,
        exportedAt: new Date().toISOString(),
        chunkCount: chunks.length,
        totalRows,
        chunks,
      });
    } catch (err) {
      console.error('Cloud backup export failed:', err);
      res.status(500).json({ error: 'Failed to export workspace backup' });
    }
  }
);

apiRouter.post(
  '/cloud-backup/restore',
  requireRole(['SUPER_ADMIN']),
  async (req: AuthedRequest, res) => {
    const rawChunks = req.body?.chunks;
    if (!Array.isArray(rawChunks)) {
      res.status(400).json({ error: 'Expected chunks array for cloud restore' });
      return;
    }
    if (rawChunks.length > 500) {
      res.status(400).json({ error: 'Too many backup chunks in single restore request (max 500)' });
      return;
    }
    try {
      const result = restoreWorkspaceChunks(db, rawChunks);
      if (isCloudSqlEnabled() && rawChunks.length > 0) {
        await flushCloudSqlSnapshotNow({ allowShrink: false });
      }
      res.json({
        ok: true,
        restoredRows: result.restoredRows,
        tablesRestored: result.tablesRestored,
      });
    } catch (err) {
      console.error('Cloud backup restore failed:', err);
      res.status(500).json({ error: 'Failed to restore workspace backup' });
    }
  }
);

// ==========================================
// 2B. NGO-OWNED GOOGLE DRIVE STORAGE & BACKUP
// ==========================================

apiRouter.get(
  '/org-backup/storage-settings',
  requireRole(['NGO_ADMIN', 'DIRECTOR', 'FINANCE_HEAD']),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId;
    if (!orgId) {
      res.status(400).json({ error: 'Organization context missing' });
      return;
    }

    const row = db
      .prepare(
        `SELECT id, name, slug, email, storage_mode, drive_email, drive_folder_id,
                drive_folder_name, drive_auto_backup, last_drive_backup_at
         FROM organizations WHERE id = ?`
      )
      .get(orgId) as Record<string, unknown> | undefined;

    if (!row) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }

    const orgName = String(row.name ?? 'NGO Workspace');
    const defaultFolderName = `ImpactMIS Backup — ${orgName}`.slice(0, 100);

    res.json({
      settings: {
        organizationId: String(row.id),
        organizationName: orgName,
        organizationSlug: String(row.slug ?? ''),
        adminEmail: req.authUser!.email,
        storageMode:
          String(row.storage_mode ?? 'GOOGLE_DRIVE_ONLY').toUpperCase() === 'CLOUD_SYNC'
            ? 'CLOUD_SYNC'
            : 'GOOGLE_DRIVE_ONLY',
        driveEmail: row.drive_email ? String(row.drive_email) : null,
        driveFolderId: row.drive_folder_id ? String(row.drive_folder_id) : null,
        driveFolderName: row.drive_folder_name ? String(row.drive_folder_name) : defaultFolderName,
        driveAutoBackup: Number(row.drive_auto_backup ?? 1) !== 0,
        lastDriveBackupAt: row.last_drive_backup_at ? String(row.last_drive_backup_at) : null,
      },
    });
  }
);

apiRouter.patch(
  '/org-backup/storage-settings',
  requireRole(['NGO_ADMIN', 'DIRECTOR']),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId;
    if (!orgId) {
      res.status(403).json({ error: 'Organization context missing' });
      return;
    }

    const b = req.body ?? {};
    const existing = db
      .prepare(
        `SELECT name, storage_mode, drive_email, drive_folder_id, drive_folder_name,
                drive_auto_backup, last_drive_backup_at
         FROM organizations WHERE id = ?`
      )
      .get(orgId) as Record<string, unknown> | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }

    const storageMode =
      b.storageMode === 'CLOUD_SYNC'
        ? 'CLOUD_SYNC'
        : b.storageMode === 'GOOGLE_DRIVE_ONLY'
        ? 'GOOGLE_DRIVE_ONLY'
        : String(existing.storage_mode ?? 'GOOGLE_DRIVE_ONLY');

    const driveEmail =
      b.driveEmail !== undefined
        ? b.driveEmail
          ? String(b.driveEmail).trim().toLowerCase().slice(0, 160)
          : null
        : existing.drive_email
        ? String(existing.drive_email)
        : null;

    const driveFolderId =
      b.driveFolderId !== undefined
        ? b.driveFolderId
          ? String(b.driveFolderId).trim().slice(0, 160)
          : null
        : existing.drive_folder_id
        ? String(existing.drive_folder_id)
        : null;

    const driveFolderName =
      b.driveFolderName !== undefined
        ? b.driveFolderName
          ? String(b.driveFolderName).trim().slice(0, 120)
          : null
        : existing.drive_folder_name
        ? String(existing.drive_folder_name)
        : `ImpactMIS Backup — ${String(existing.name ?? 'NGO')}`.slice(0, 100);

    const driveAutoBackup =
      typeof b.driveAutoBackup === 'boolean'
        ? b.driveAutoBackup
          ? 1
          : 0
        : Number(existing.drive_auto_backup ?? 1);

    const lastDriveBackupAt =
      b.lastDriveBackupAt !== undefined
        ? b.lastDriveBackupAt
          ? String(b.lastDriveBackupAt).trim().slice(0, 60)
          : null
        : existing.last_drive_backup_at
        ? String(existing.last_drive_backup_at)
        : null;

    db.prepare(
      `UPDATE organizations
       SET storage_mode = ?,
           drive_email = ?,
           drive_folder_id = ?,
           drive_folder_name = ?,
           drive_auto_backup = ?,
           last_drive_backup_at = ?
       WHERE id = ?`
    ).run(
      storageMode,
      driveEmail,
      driveFolderId,
      driveFolderName,
      driveAutoBackup,
      lastDriveBackupAt,
      orgId
    );

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'DRIVE_STORAGE_SETTINGS_UPDATED', 'Organization', ?, ?, ?)`
    ).run(
      uid('aud'),
      orgId,
      req.authUser!.id,
      orgId,
      JSON.stringify({ storageMode, driveEmail, driveFolderName, driveAutoBackup: Boolean(driveAutoBackup) }),
      new Date().toISOString()
    );

    res.json({
      ok: true,
      settings: {
        organizationId: orgId,
        storageMode,
        driveEmail,
        driveFolderId,
        driveFolderName,
        driveAutoBackup: Boolean(driveAutoBackup),
        lastDriveBackupAt,
      },
    });
  }
);

apiRouter.get(
  '/org-backup/export',
  requireRole(['NGO_ADMIN', 'DIRECTOR', 'PROGRAM_MANAGER']),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId;
    if (!orgId) {
      res.status(403).json({ error: 'Organization context missing' });
      return;
    }

    try {
      const bundle = exportOrganizationBackup(db, orgId);
      res.json({ ok: true, backup: bundle });
    } catch (err) {
      console.error('NGO backup export failed:', err);
      res.status(500).json({ error: 'Failed to export NGO backup' });
    }
  }
);

apiRouter.post(
  '/org-backup/restore',
  requireRole(['NGO_ADMIN', 'DIRECTOR', 'PROGRAM_MANAGER']),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId;
    if (!orgId) {
      res.status(403).json({ error: 'Organization context missing' });
      return;
    }

    const backupObj = req.body?.backup && typeof req.body.backup === 'object' ? req.body.backup : req.body;
    const rawChunks = backupObj?.chunks;

    if (!Array.isArray(rawChunks) || rawChunks.length === 0) {
      res.status(400).json({ error: 'Valid NGO backup file containing chunks array is required.' });
      return;
    }
    if (rawChunks.length > 500) {
      res.status(400).json({ error: 'Too many backup chunks in single restore request (max 500).' });
      return;
    }
    if (backupObj?.organizationId && String(backupObj.organizationId) !== orgId) {
      res.status(403).json({
        error: 'This backup belongs to a different NGO workspace and cannot be restored here.',
      });
      return;
    }

    try {
      const result = restoreOrganizationBackup(db, orgId, rawChunks);
      db.prepare(
        `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
         VALUES (?, ?, ?, 'DRIVE_BACKUP_RESTORED', 'Organization', ?, ?, ?)`
      ).run(
        uid('aud'),
        orgId,
        req.authUser!.id,
        orgId,
        JSON.stringify({
          restoredRows: result.restoredRows,
          tablesRestored: result.tablesRestored,
          rejectedCrossTenantRows: result.rejectedCrossTenantRows,
        }),
        new Date().toISOString()
      );
      if (isCloudSqlEnabled()) {
        await flushCloudSqlSnapshotNow({ allowShrink: false });
      }
      res.json({ ok: true, ...result });
    } catch (err) {
      console.error('NGO backup restore failed:', err);
      res.status(500).json({ error: 'Failed to restore NGO backup' });
    }
  }
);

apiRouter.get('/cloudsql/workspace', requireFirebaseAuth, async (req: AuthRequest, res) => {
  try {
    const fbUser = req.user!;
    await getOrCreateCloudUser(fbUser.uid, fbUser.email ?? '', fbUser.name ?? null);
    const snap = await loadWorkspaceSnapshotFromPg('primary');
    if (!snap?.chunksJson) {
      res.json({ ok: true, restoredRows: 0, totalRows: 0, updatedAt: null });
      return;
    }
    const parsed = JSON.parse(snap.chunksJson);
    const result = Array.isArray(parsed)
      ? restoreWorkspaceChunks(db, parsed)
      : { restoredRows: 0, tablesRestored: 0 };
    res.json({
      ok: true,
      restoredRows: result.restoredRows,
      totalRows: snap.totalRows,
      updatedAt: snap.updatedAt,
    });
  } catch (error: unknown) {
    console.error('Cloud SQL workspace load failed:', error);
    const message = error instanceof Error ? error.message : 'Failed to load workspace';
    res.status(500).json({ error: message });
  }
});

apiRouter.post('/cloudsql/workspace/sync', requireFirebaseAuth, async (req: AuthRequest, res) => {
  try {
    const fbUser = req.user!;
    const cloudUser = await getOrCreateCloudUser(
      fbUser.uid,
      fbUser.email ?? '',
      fbUser.name ?? null
    );
    const { chunks, totalRows } = exportWorkspaceChunks(db, { excludePrivateDriveOrgs: false });
    await saveWorkspaceSnapshotToPg(
      JSON.stringify(chunks),
      totalRows,
      cloudUser?.id ?? null,
      'primary'
    );
    res.json({ ok: true, chunkCount: chunks.length, totalRows });
  } catch (error: unknown) {
    console.error('Cloud SQL workspace sync failed:', error);
    const message = error instanceof Error ? error.message : 'Failed to sync workspace';
    res.status(500).json({ error: message });
  }
});

apiRouter.get('/cloudsql/finance', requireFirebaseAuth, async (req: AuthRequest, res) => {
  try {
    const fbUser = req.user!;
    await getOrCreateCloudUser(fbUser.uid, fbUser.email ?? '', fbUser.name ?? null);
    const orgId = typeof req.query.organizationId === 'string' ? req.query.organizationId : undefined;
    const [entries, ucBudgetHeads] = await Promise.all([
      listFinanceEntriesFromPg(orgId),
      listUcBudgetHeadsFromPg(orgId),
    ]);
    res.json({ ok: true, entries, ucBudgetHeads });
  } catch (error: unknown) {
    console.error('Cloud SQL finance query failed:', error);
    const message = error instanceof Error ? error.message : 'Failed to load finance data';
    res.status(500).json({ error: message });
  }
});

apiRouter.patch(
  '/tenants/:id',
  requireRole(['SUPER_ADMIN']),
  (req: AuthedRequest, res) => {
    const { id } = req.params;
    const b = req.body ?? {};
    const existing = db
      .prepare(`SELECT * FROM organizations WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'NGO not found' });
      return;
    }

    const nextStatus =
      b.status !== undefined ? String(b.status) : String(existing.status);
    if (!['ACTIVE', 'SUSPENDED', 'PENDING'].includes(nextStatus)) {
      res.status(400).json({ error: 'Invalid organization status' });
      return;
    }

    const nextName =
      b.name !== undefined ? String(b.name).trim() : String(existing.name);
    const nextEmail =
      b.email !== undefined ? String(b.email).trim().toLowerCase() : String(existing.email);
    if (nextName.length < 2 || !nextEmail.includes('@')) {
      res.status(400).json({ error: 'Valid NGO name and official email are required' });
      return;
    }

    const nextTier =
      b.subscriptionTier !== undefined &&
      ['STARTER', 'STANDARD', 'ENTERPRISE'].includes(String(b.subscriptionTier))
        ? String(b.subscriptionTier)
        : String(existing.subscription_tier);

    const nextPhone =
      b.phone !== undefined ? (String(b.phone).trim() || null) : (existing.phone as string | null);
    const nextRegNo =
      b.registrationNumber !== undefined
        ? (String(b.registrationNumber).trim() || null)
        : (existing.registration_number as string | null);
    const nextDistrict =
      b.district !== undefined
        ? (String(b.district).trim() || null)
        : (existing.district as string | null);
    const nextState =
      b.state !== undefined ? (String(b.state).trim() || null) : (existing.state as string | null);
    const nextMission =
      b.mission !== undefined
        ? (String(b.mission).trim() || null)
        : (existing.mission as string | null);

    db.prepare(
      `UPDATE organizations
       SET name = ?, email = ?, phone = ?, registration_number = ?, district = ?, state = ?, mission = ?, status = ?, subscription_tier = ?
       WHERE id = ?`
    ).run(
      nextName,
      nextEmail,
      nextPhone,
      nextRegNo,
      nextDistrict,
      nextState,
      nextMission,
      nextStatus,
      nextTier,
      id
    );

    res.json({
      id,
      name: nextName,
      email: nextEmail,
      phone: nextPhone,
      registrationNumber: nextRegNo,
      district: nextDistrict,
      state: nextState,
      mission: nextMission,
      status: nextStatus,
      subscriptionTier: nextTier,
    });
  }
);

apiRouter.delete(
  '/tenants/:id',
  requireRole(['SUPER_ADMIN']),
  (req: AuthedRequest, res) => {
    const orgId = String(req.params.id ?? '').trim();
    if (!orgId) {
      res.status(400).json({ error: 'Invalid organization identifier' });
      return;
    }

    const existing = db
      .prepare(`SELECT id, name, slug, email, logo_url, photo_url FROM organizations WHERE id = ?`)
      .get(orgId) as
      | {
          id: string;
          name: string;
          slug: string;
          email: string;
          logo_url: string | null;
          photo_url: string | null;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'NGO not found' });
      return;
    }

    const hasSuperAdmin = db
      .prepare(`SELECT id FROM users WHERE organization_id = ? AND role = 'SUPER_ADMIN'`)
      .get(orgId);
    if (hasSuperAdmin) {
      res.status(403).json({ error: 'Cannot delete an organization linked to a Super Admin account' });
      return;
    }

    db.exec('BEGIN');
    try {
      // Delete leaf/dependent tables referencing users(id), grants(id), targets(id), and projects(id) before deleting users & organization
      db.prepare(`DELETE FROM daily_activity_entries WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM scheduled_reports WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM form_submissions WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM bulk_import_jobs WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM dashboard_widgets WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM form_templates WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM financial_transactions WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM grants WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM analytical_reports WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM targets WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM user_assignments WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM activities WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM projects WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM villages WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM talukas WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM districts WHERE organization_id = ?`).run(orgId);
      db.prepare(`UPDATE users SET reporting_to_id = NULL WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM users WHERE organization_id = ?`).run(orgId);
      db.prepare(`DELETE FROM organizations WHERE id = ?`).run(orgId);

      db.prepare(
        `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
         VALUES (?, NULL, ?, 'TENANT_DELETED', 'ORGANIZATION', ?, ?, ?)`
      ).run(
        uid('aud'),
        req.authUser!.id,
        orgId,
        JSON.stringify({ name: existing.name, slug: existing.slug, email: existing.email }),
        new Date().toISOString()
      );

      db.exec('COMMIT');
      safeRemoveBrandingImage(existing.logo_url);
      safeRemoveBrandingImage(existing.photo_url);
      res.json({ ok: true, id: orgId });
    } catch (err) {
      db.exec('ROLLBACK');
      console.error('Delete NGO tenant error:', err);
      res.status(500).json({ error: 'Failed to permanently delete NGO tenant' });
    }
  }
);

apiRouter.get(
  '/tenants/:id/staff',
  requireRole(['SUPER_ADMIN']),
  (req: AuthedRequest, res) => {
    const { id } = req.params;
    const org = db
      .prepare(`SELECT id, name FROM organizations WHERE id = ?`)
      .get(id) as { id: string; name: string } | undefined;
    if (!org) {
      res.status(404).json({ error: 'NGO not found' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT u.id, u.email, u.full_name, u.role, u.designation, u.is_active,
                u.is_reporting_officer, u.password_hash,
                (SELECT COUNT(*) FROM user_assignments a WHERE a.user_id = u.id) AS assignment_count
         FROM users u
         WHERE u.organization_id = ?
         ORDER BY CASE WHEN u.role = 'NGO_ADMIN' THEN 0 ELSE 1 END, u.full_name ASC`
      )
      .all(id) as Record<string, unknown>[];

    res.json({
      organization: org,
      staff: rows.map((r) => ({
        id: String(r.id),
        email: String(r.email),
        fullName: String(r.full_name),
        role: String(r.role),
        designation: r.designation ? String(r.designation) : null,
        isActive: Boolean(r.is_active),
        isReportingOfficer: Boolean(r.is_reporting_officer),
        isPasswordLocked: String(r.password_hash ?? '').startsWith('locked:'),
        assignmentCount: Number(r.assignment_count ?? 0),
      })),
    });
  }
);

apiRouter.patch(
  '/tenants/:id/admin-credentials',
  requireRole(['SUPER_ADMIN']),
  (req: AuthedRequest, res) => {
    const { id } = req.params;
    const userId = String(req.body?.userId ?? '').trim();
    const newEmail = req.body?.email ? String(req.body.email).trim().toLowerCase() : null;
    const newPassword = req.body?.password ? String(req.body.password).trim() : null;

    if (!userId || (!newEmail && !newPassword)) {
      res.status(400).json({ error: 'Specify target user and new email or password' });
      return;
    }
    if (newPassword && newPassword.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters long' });
      return;
    }

    const targetUser = db
      .prepare(`SELECT id, email, role FROM users WHERE id = ? AND organization_id = ?`)
      .get(userId, id) as { id: string; email: string; role: string } | undefined;
    if (!targetUser) {
      res.status(404).json({ error: 'User account not found for this organization' });
      return;
    }

    let effectiveEmail = targetUser.email.trim().toLowerCase();
    if (newEmail && newEmail !== effectiveEmail) {
      const dup = db
        .prepare(`SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND id != ?`)
        .get(newEmail, userId);
      if (dup) {
        res.status(409).json({ error: 'That login email is already in use' });
        return;
      }
      db.prepare(`UPDATE users SET email = ? WHERE id = ?`).run(newEmail, userId);
      effectiveEmail = newEmail;
    }

    if (newPassword) {
      db.prepare(`UPDATE users SET password_hash = ?, is_active = 1 WHERE id = ?`).run(
        hashPassword(newPassword),
        userId
      );
    }

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'NGO_ADMIN_CREDENTIALS_UPDATED', 'User', ?, ?, ?)`
    ).run(
      uid('aud'),
      id,
      req.authUser!.id,
      userId,
      JSON.stringify({ emailUpdated: Boolean(newEmail), passwordUpdated: Boolean(newPassword) }),
      new Date().toISOString()
    );

    res.json({ updated: true, email: effectiveEmail });
  }
);

// ==========================================
// 3. NGO PROFILE MANAGEMENT
// ==========================================

apiRouter.get('/ngo-profile', requireAuth, (req: AuthedRequest, res) => {
  const orgId = req.authUser!.organizationId;
  if (!orgId) {
    res.status(400).json({ error: 'No NGO bound to user' });
    return;
  }

  const r = db
    .prepare(`SELECT * FROM organizations WHERE id = ?`)
    .get(orgId) as Record<string, unknown> | undefined;
  if (!r) {
    res.status(404).json({ error: 'Organization not found' });
    return;
  }

  res.json({
    organization: {
      id: String(r.id),
      name: String(r.name),
      slug: String(r.slug),
      registrationNumber: r.registration_number ? String(r.registration_number) : '',
      panOrTaxId: r.pan_or_tax_id ? String(r.pan_or_tax_id) : '',
      email: String(r.email),
      phone: r.phone ? String(r.phone) : '',
      website: r.website ? String(r.website) : '',
      mission: r.mission ? String(r.mission) : '',
      vision: r.vision ? String(r.vision) : '',
      addressLine1: r.address_line1 ? String(r.address_line1) : '',
      city: r.city ? String(r.city) : '',
      district: r.district ? String(r.district) : '',
      state: r.state ? String(r.state) : '',
      country: String(r.country),
      postalCode: r.postal_code ? String(r.postal_code) : '',
      status: String(r.status),
      subscriptionTier: String(r.subscription_tier),
      logoUrl: r.logo_url ? String(r.logo_url) : null,
      photoUrl: r.photo_url ? String(r.photo_url) : null,
    },
  });
});

apiRouter.patch(
  '/ngo-profile',
  requireRole(['NGO_ADMIN']),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId;
    if (!orgId) {
      res.status(403).json({ error: 'Organization context missing' });
      return;
    }

    const b = req.body ?? {};
    const name = String(b.name ?? '').trim();
    const email = String(b.email ?? '').trim().toLowerCase();
    const website = b.website ? String(b.website).trim() : '';

    if (name.length < 2 || !email.includes('@')) {
      res.status(400).json({ error: 'Valid NGO legal name and email are required' });
      return;
    }
    if (!isValidUrl(website)) {
      res.status(400).json({ error: 'Website URL must start with http:// or https://' });
      return;
    }

    db.prepare(
      `UPDATE organizations SET
        name = ?, registration_number = ?, pan_or_tax_id = ?, email = ?,
        phone = ?, website = ?, mission = ?, vision = ?,
        address_line1 = ?, city = ?, district = ?, state = ?, country = ?, postal_code = ?
       WHERE id = ?`
    ).run(
      name,
      b.registrationNumber ? String(b.registrationNumber).trim() : null,
      b.panOrTaxId ? String(b.panOrTaxId).trim() : null,
      email,
      b.phone ? String(b.phone).trim() : null,
      website || null,
      b.mission ? String(b.mission).trim() : null,
      b.vision ? String(b.vision).trim() : null,
      b.addressLine1 ? String(b.addressLine1).trim() : null,
      b.city ? String(b.city).trim() : null,
      b.district ? String(b.district).trim() : null,
      b.state ? String(b.state).trim() : null,
      String(b.country ?? 'India').trim() || 'India',
      b.postalCode ? String(b.postalCode).trim() : null,
      orgId
    );

    res.json({ updated: true });
  }
);

apiRouter.post(
  '/ngo-profile/media',
  requireRole(['NGO_ADMIN']),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    if (!orgId) {
      res.status(403).json({ error: 'Organization context missing' });
      return;
    }

    const kind = String(req.body?.kind ?? '');
    const imageData = String(req.body?.imageData ?? '');
    if (kind !== 'logo' && kind !== 'photo') {
      res.status(400).json({ error: 'Media type must be logo or photo' });
      return;
    }

    const saved = saveValidatedBrandingImage(imageData, kind);
    if ('error' in saved) {
      res.status(400).json({ error: saved.error });
      return;
    }

    const current = db
      .prepare(`SELECT logo_url, photo_url FROM organizations WHERE id = ?`)
      .get(orgId) as { logo_url: string | null; photo_url: string | null } | undefined;

    if (!current) {
      safeRemoveBrandingImage(saved.url);
      res.status(404).json({ error: 'Organization not found' });
      return;
    }

    if (kind === 'logo') {
      db.prepare(`UPDATE organizations SET logo_url = ? WHERE id = ?`).run(saved.url, orgId);
      safeRemoveBrandingImage(current.logo_url);
    } else {
      db.prepare(`UPDATE organizations SET photo_url = ? WHERE id = ?`).run(saved.url, orgId);
      safeRemoveBrandingImage(current.photo_url);
    }

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'NGO_MEDIA_UPDATED', 'ORGANIZATION', ?, ?, ?)`
    ).run(
      uid('aud'),
      orgId,
      req.authUser!.id,
      orgId,
      JSON.stringify({ kind, url: saved.url }),
      new Date().toISOString()
    );

    res.json({ ok: true, kind, url: saved.url });
  }
);

apiRouter.delete(
  '/ngo-profile/media/:kind',
  requireRole(['NGO_ADMIN']),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    const kind = String(req.params.kind ?? '');
    if (!orgId) {
      res.status(403).json({ error: 'Organization context missing' });
      return;
    }
    if (kind !== 'logo' && kind !== 'photo') {
      res.status(400).json({ error: 'Media type must be logo or photo' });
      return;
    }

    const current = db
      .prepare(`SELECT logo_url, photo_url FROM organizations WHERE id = ?`)
      .get(orgId) as { logo_url: string | null; photo_url: string | null } | undefined;

    if (!current) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }

    if (kind === 'logo') {
      db.prepare(`UPDATE organizations SET logo_url = NULL WHERE id = ?`).run(orgId);
      safeRemoveBrandingImage(current.logo_url);
    } else {
      db.prepare(`UPDATE organizations SET photo_url = NULL WHERE id = ?`).run(orgId);
      safeRemoveBrandingImage(current.photo_url);
    }

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'NGO_MEDIA_REMOVED', 'ORGANIZATION', ?, ?, ?)`
    ).run(
      uid('aud'),
      orgId,
      req.authUser!.id,
      orgId,
      JSON.stringify({ kind }),
      new Date().toISOString()
    );

    res.json({ ok: true, kind });
  }
);

// ==========================================
// 4. STAFF ACCOUNTS, HIERARCHY & AREA ISOLATION
// ==========================================

const STAFF_ASSIGNABLE_ROLES: SystemRole[] = [
  'NGO_ADMIN',
  'DIRECTOR',
  'PROGRAM_MANAGER',
  'PROJECT_COORDINATOR',
  'FIELD_COORDINATOR',
  'FIELD_STAFF',
  'VOLUNTEER',
  'ACCOUNTANT',
  'FINANCE_HEAD',
];

apiRouter.get(
  '/staff',
  requireRole(['NGO_ADMIN', 'DIRECTOR', 'PROGRAM_MANAGER']),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const rows = db
      .prepare(
        `SELECT u.id, u.email, u.full_name, u.phone, u.role, u.designation,
                u.is_reporting_officer, u.reporting_to_id, u.is_active, u.created_at,
                m.full_name AS reporting_to_name,
                (SELECT COUNT(*) FROM user_assignments a WHERE a.user_id = u.id) AS assignment_count
         FROM users u
         LEFT JOIN users m ON m.id = u.reporting_to_id
         WHERE u.organization_id = ?
         ORDER BY u.is_active DESC, u.created_at DESC`
      )
      .all(orgId) as Record<string, unknown>[];

    res.json({
      staff: rows.map((r) => ({
        id: String(r.id),
        email: String(r.email),
        fullName: String(r.full_name),
        phone: r.phone ? String(r.phone) : null,
        role: String(r.role),
        designation: r.designation ? String(r.designation) : null,
        isReportingOfficer: Boolean(r.is_reporting_officer),
        reportingToId: r.reporting_to_id ? String(r.reporting_to_id) : null,
        reportingToName: r.reporting_to_name ? String(r.reporting_to_name) : null,
        isActive: Boolean(r.is_active),
        assignmentCount: Number(r.assignment_count ?? 0),
      })),
    });
  }
);

apiRouter.post(
  '/staff',
  requireRole(['NGO_ADMIN']),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const b = req.body ?? {};
    const fullName = String(b.fullName ?? '').trim();
    const email = String(b.email ?? '').trim().toLowerCase();
    const role = String(b.role ?? 'FIELD_STAFF') as SystemRole;
    const password = String(b.password ?? '').trim();
    const reportingToId = b.reportingToId ? String(b.reportingToId) : null;

    if (fullName.length < 2 || !email.includes('@') || password.length < 8) {
      res.status(400).json({ error: 'Name, valid email, and 8+ character password are required' });
      return;
    }
    if (!STAFF_ASSIGNABLE_ROLES.includes(role)) {
      res.status(400).json({ error: 'Invalid staff role' });
      return;
    }

    const dup = db.prepare(`SELECT id FROM users WHERE LOWER(TRIM(email)) = ?`).get(email);
    if (dup) {
      res.status(409).json({ error: 'Email already registered' });
      return;
    }

    if (reportingToId) {
      const mgr = db
        .prepare(`SELECT id FROM users WHERE id = ? AND organization_id = ? AND is_active = 1`)
        .get(reportingToId, orgId);
      if (!mgr) {
        res.status(400).json({ error: 'Selected Reporting Officer not found in this organization' });
        return;
      }
    }

    const id = uid('usr');
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (id, organization_id, email, password_hash, full_name, phone, role, designation, is_reporting_officer, reporting_to_id, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(
      id,
      orgId,
      email,
      hashPassword(password),
      fullName,
      b.phone ? String(b.phone).trim() : null,
      role,
      b.designation ? String(b.designation).trim() : null,
      b.isReportingOfficer ? 1 : 0,
      reportingToId,
      now
    );

    res.status(201).json({ id, email, fullName, role });
  }
);

apiRouter.patch(
  '/staff/:id',
  requireRole(['NGO_ADMIN']),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const { id } = req.params;
    const existing = db
      .prepare(`SELECT * FROM users WHERE id = ? AND organization_id = ?`)
      .get(id, orgId) as Record<string, unknown> | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Staff member not found' });
      return;
    }

    const b = req.body ?? {};
    if (b.isActive === false && id === req.authUser!.id) {
      res.status(400).json({ error: 'You cannot deactivate your own admin account' });
      return;
    }

    const newEmail = b.email !== undefined ? String(b.email).trim().toLowerCase() : null;
    if (newEmail !== null) {
      if (!newEmail.includes('@')) {
        res.status(400).json({ error: 'Please enter a valid login email' });
        return;
      }
      if (newEmail !== String(existing.email).trim().toLowerCase()) {
        const dup = db
          .prepare(`SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND id != ?`)
          .get(newEmail, id);
        if (dup) {
          res.status(409).json({ error: 'That login email is already registered' });
          return;
        }
      }
    }

    const newPassword = b.newPassword !== undefined ? String(b.newPassword).trim() : null;
    if (newPassword !== null && newPassword.length < 8) {
      res.status(400).json({ error: 'New password must be at least 8 characters long' });
      return;
    }

    if (b.reportingToId !== undefined) {
      const targetMgr = b.reportingToId ? String(b.reportingToId) : null;
      if (targetMgr) {
        const mgr = db
          .prepare(`SELECT id FROM users WHERE id = ? AND organization_id = ?`)
          .get(targetMgr, orgId);
        if (!mgr) {
          res.status(400).json({ error: 'Reporting Officer does not belong to this NGO' });
          return;
        }
      }

      const nodes = (
        db
          .prepare(`SELECT id, reporting_to_id FROM users WHERE organization_id = ?`)
          .all(orgId) as { id: string; reporting_to_id: string | null }[]
      ).map((n) => ({ id: n.id, reportingToId: n.reporting_to_id }));

      if (wouldCreateHierarchyCycle(nodes, id, targetMgr)) {
        res.status(400).json({ error: 'Invalid hierarchy: creates a circular reporting loop' });
        return;
      }
    }

    db.prepare(
      `UPDATE users SET
        email = COALESCE(?, email),
        password_hash = COALESCE(?, password_hash),
        is_reporting_officer = COALESCE(?, is_reporting_officer),
        reporting_to_id = CASE WHEN ? = 1 THEN ? ELSE reporting_to_id END,
        role = COALESCE(?, role),
        is_active = COALESCE(?, is_active)
       WHERE id = ? AND organization_id = ?`
    ).run(
      newEmail,
      newPassword ? hashPassword(newPassword) : null,
      b.isReportingOfficer !== undefined ? (b.isReportingOfficer ? 1 : 0) : null,
      b.reportingToId !== undefined ? 1 : 0,
      b.reportingToId ? String(b.reportingToId) : null,
      b.role && STAFF_ASSIGNABLE_ROLES.includes(b.role) ? String(b.role) : null,
      b.isActive !== undefined ? (b.isActive ? 1 : 0) : null,
      id,
      orgId
    );

    res.json({ updated: true });
  }
);

apiRouter.get(
  '/assignments',
  requireRole(['NGO_ADMIN', 'DIRECTOR', 'PROGRAM_MANAGER']),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const rows = db
      .prepare(
        `SELECT a.*, u.full_name AS user_name, u.role AS user_role,
                p.code AS project_code, p.name AS project_name,
                d.name AS district_name, t.name AS taluka_name, v.name AS village_name
         FROM user_assignments a
         JOIN users u ON u.id = a.user_id
         LEFT JOIN projects p ON p.id = a.project_id
         LEFT JOIN districts d ON d.id = a.district_id
         LEFT JOIN talukas t ON t.id = a.taluka_id
         LEFT JOIN villages v ON v.id = a.village_id
         WHERE a.organization_id = ?
         ORDER BY a.assigned_at DESC`
      )
      .all(orgId) as Record<string, unknown>[];

    res.json({
      assignments: rows.map((r) => ({
        id: String(r.id),
        userId: String(r.user_id),
        userName: String(r.user_name),
        userRole: String(r.user_role),
        projectId: r.project_id ? String(r.project_id) : null,
        projectCode: r.project_code ? String(r.project_code) : null,
        projectName: r.project_name ? String(r.project_name) : null,
        districtName: r.district_name ? String(r.district_name) : null,
        talukaName: r.taluka_name ? String(r.taluka_name) : null,
        villageName: r.village_name ? String(r.village_name) : null,
        canView: Boolean(r.can_view),
        canSubmit: Boolean(r.can_submit),
        canVerify: Boolean(r.can_verify),
      })),
    });
  }
);

apiRouter.post(
  '/assignments',
  requireRole(['NGO_ADMIN', 'DIRECTOR']),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const b = req.body ?? {};
    const userId = String(b.userId ?? '');
    const projectId = b.projectId ? String(b.projectId) : null;
    const districtId = b.districtId ? String(b.districtId) : null;
    const talukaId = b.talukaId ? String(b.talukaId) : null;
    const villageId = b.villageId ? String(b.villageId) : null;

    if (!userId || (!projectId && !districtId && !talukaId && !villageId)) {
      res.status(400).json({ error: 'Select a staff member and at least one project or area' });
      return;
    }

    const user = db
      .prepare(`SELECT id FROM users WHERE id = ? AND organization_id = ?`)
      .get(userId, orgId);
    if (!user) {
      res.status(404).json({ error: 'Staff member not found' });
      return;
    }

    if (projectId && !db.prepare(`SELECT id FROM projects WHERE id = ? AND organization_id = ?`).get(projectId, orgId)) {
      res.status(400).json({ error: 'Invalid project' });
      return;
    }
    if (districtId && !db.prepare(`SELECT id FROM districts WHERE id = ? AND organization_id = ?`).get(districtId, orgId)) {
      res.status(400).json({ error: 'Invalid district' });
      return;
    }
    if (talukaId && !db.prepare(`SELECT id FROM talukas WHERE id = ? AND organization_id = ?`).get(talukaId, orgId)) {
      res.status(400).json({ error: 'Invalid taluka' });
      return;
    }
    if (villageId && !db.prepare(`SELECT id FROM villages WHERE id = ? AND organization_id = ?`).get(villageId, orgId)) {
      res.status(400).json({ error: 'Invalid village' });
      return;
    }

    const id = uid('asg');
    db.prepare(
      `INSERT INTO user_assignments (id, organization_id, user_id, project_id, district_id, taluka_id, village_id, can_view, can_submit, can_verify, assigned_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      orgId,
      userId,
      projectId,
      districtId,
      talukaId,
      villageId,
      b.canView !== false ? 1 : 0,
      b.canSubmit !== false ? 1 : 0,
      b.canVerify ? 1 : 0,
      new Date().toISOString()
    );

    res.status(201).json({ id });
  }
);

apiRouter.delete(
  '/assignments/:id',
  requireRole(['NGO_ADMIN', 'DIRECTOR']),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const result = db
      .prepare(`DELETE FROM user_assignments WHERE id = ? AND organization_id = ?`)
      .run(req.params.id, orgId);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Assignment not found' });
      return;
    }
    res.json({ deleted: true });
  }
);

// ==========================================
// 5. GEOGRAPHY, PROJECTS, ACTIVITIES & TARGETS
// ==========================================

apiRouter.get('/geography', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!user.organizationId) {
    res.json({ districts: [], talukas: [], villages: [], unrestricted: false });
    return;
  }

  const scope = getUserScopeFilter(user);
  const districts = db
    .prepare(`SELECT id, organization_id AS organizationId, name, state FROM districts WHERE organization_id = ? ORDER BY name`)
    .all(user.organizationId);
  const talukas = db
    .prepare(
      `SELECT t.id, t.organization_id AS organizationId, t.district_id AS districtId, d.name AS districtName, t.name
       FROM talukas t JOIN districts d ON d.id = t.district_id
       WHERE t.organization_id = ? ORDER BY t.name`
    )
    .all(user.organizationId);

  let villages: unknown[] = [];
  if (scope.unrestricted) {
    villages = db
      .prepare(
        `SELECT v.id, v.organization_id AS organizationId, v.district_id AS districtId, v.taluka_id AS talukaId,
                d.name AS districtName, t.name AS talukaName, v.name, v.latitude, v.longitude, v.population, v.total_households AS totalHouseholds
         FROM villages v
         JOIN districts d ON d.id = v.district_id
         JOIN talukas t ON t.id = v.taluka_id
         WHERE v.organization_id = ? ORDER BY v.name`
      )
      .all(user.organizationId);
  } else if (scope.villageIds.length > 0) {
    const ph = scope.villageIds.map(() => '?').join(',');
    villages = db
      .prepare(
        `SELECT v.id, v.organization_id AS organizationId, v.district_id AS districtId, v.taluka_id AS talukaId,
                d.name AS districtName, t.name AS talukaName, v.name, v.latitude, v.longitude, v.population, v.total_households AS totalHouseholds
         FROM villages v
         JOIN districts d ON d.id = v.district_id
         JOIN talukas t ON t.id = v.taluka_id
         WHERE v.organization_id = ? AND v.id IN (${ph}) ORDER BY v.name`
      )
      .all(user.organizationId, ...scope.villageIds);
  }

  res.json({ districts, talukas, villages, unrestricted: scope.unrestricted });
});

apiRouter.post(
  '/geography',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const b = req.body ?? {};
    const level = String(b.level ?? '');
    const name = String(b.name ?? '').trim();

    if (name.length < 2) {
      res.status(400).json({ error: 'Location name is required' });
      return;
    }

    try {
      if (level === 'DISTRICT') {
        const id = uid('dist');
        db.prepare(`INSERT INTO districts (id, organization_id, name, state) VALUES (?, ?, ?, ?)`).run(
          id,
          orgId,
          name,
          b.state ? String(b.state).trim() : null
        );
        await flushCloudSqlSnapshotNow();
        res.status(201).json({ id, name });
        return;
      }

      if (level === 'TALUKA') {
        const districtId = String(b.districtId ?? '');
        if (!db.prepare(`SELECT id FROM districts WHERE id = ? AND organization_id = ?`).get(districtId, orgId)) {
          res.status(400).json({ error: 'Valid parent district required' });
          return;
        }
        const id = uid('tal');
        db.prepare(`INSERT INTO talukas (id, organization_id, district_id, name) VALUES (?, ?, ?, ?)`).run(
          id,
          orgId,
          districtId,
          name
        );
        await flushCloudSqlSnapshotNow();
        res.status(201).json({ id, name });
        return;
      }

      if (level === 'VILLAGE') {
        const districtId = String(b.districtId ?? '');
        const talukaId = String(b.talukaId ?? '');
        if (!db.prepare(`SELECT id FROM talukas WHERE id = ? AND district_id = ? AND organization_id = ?`).get(talukaId, districtId, orgId)) {
          res.status(400).json({ error: 'Taluka and District mismatch' });
          return;
        }
        const id = uid('vil');
        db.prepare(
          `INSERT INTO villages (id, organization_id, district_id, taluka_id, name, latitude, longitude, population, total_households)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          orgId,
          districtId,
          talukaId,
          name,
          b.latitude ? Number(b.latitude) : 18.45,
          b.longitude ? Number(b.longitude) : 73.75,
          b.population ? Number(b.population) : null,
          b.totalHouseholds ? Number(b.totalHouseholds) : null
        );
        await flushCloudSqlSnapshotNow();
        res.status(201).json({ id, name });
        return;
      }

      res.status(400).json({ error: 'Invalid location level' });
    } catch {
      res.status(400).json({ error: 'Location already exists or invalid parameters' });
    }
  }
);

apiRouter.delete(
  '/geography/villages/:id',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    const villageId = String(req.params.id ?? '').trim();
    if (!orgId || !villageId) {
      res.status(400).json({ error: 'Invalid village identifier' });
      return;
    }

    const existing = db
      .prepare(`SELECT id, name FROM villages WHERE id = ? AND organization_id = ?`)
      .get(villageId, orgId) as { id: string; name: string } | undefined;

    if (!existing) {
      res.json({ ok: true, deleted: true, alreadyRemoved: true, id: villageId, deletedCount: 0 });
      return;
    }

    db.exec('BEGIN');
    try {
      db.prepare(`UPDATE daily_activity_entries SET village_id = NULL WHERE village_id = ? AND organization_id = ?`).run(villageId, orgId);
      db.prepare(`UPDATE form_submissions SET village_id = NULL WHERE village_id = ? AND organization_id = ?`).run(villageId, orgId);
      db.prepare(`UPDATE financial_transactions SET village_id = NULL WHERE village_id = ? AND organization_id = ?`).run(villageId, orgId);
      db.prepare(`UPDATE grants SET village_id = NULL WHERE village_id = ? AND organization_id = ?`).run(villageId, orgId);
      db.prepare(`UPDATE targets SET village_id = NULL WHERE village_id = ? AND organization_id = ?`).run(villageId, orgId);
      db.prepare(`DELETE FROM user_assignments WHERE village_id = ? AND organization_id = ?`).run(villageId, orgId);

      const result = db
        .prepare(`DELETE FROM villages WHERE id = ? AND organization_id = ?`)
        .run(villageId, orgId);

      if (result.changes === 0) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Village not found' });
        return;
      }

      db.prepare(
        `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
         VALUES (?, ?, ?, 'VILLAGE_DELETED', 'VILLAGE', ?, ?, ?)`
      ).run(
        uid('aud'),
        orgId,
        req.authUser!.id,
        villageId,
        JSON.stringify({ name: existing.name }),
        new Date().toISOString()
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    await flushCloudSqlSnapshotNow({ allowShrink: true });
    res.json({ ok: true, id: villageId, deletedCount: 1 });
  }
);

apiRouter.post(
  '/geography/villages/bulk-delete',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    if (!orgId) {
      res.status(400).json({ error: 'Organization context required' });
      return;
    }

    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const cleanIds: string[] = Array.from(
      new Set<string>(rawIds.map((id: unknown) => String(id ?? '').trim()).filter(Boolean))
    );
    if (cleanIds.length === 0) {
      res.status(400).json({ error: 'Select at least one village to delete.' });
      return;
    }
    if (cleanIds.length > 2000) {
      res.status(400).json({ error: 'Cannot delete more than 2,000 villages at once.' });
      return;
    }

    const deletedIds: string[] = [];
    db.exec('BEGIN');
    try {
      for (const villageId of cleanIds) {
        const existing = db
          .prepare(`SELECT id FROM villages WHERE id = ? AND organization_id = ?`)
          .get(villageId, orgId) as { id: string } | undefined;
        if (!existing) continue;

        db.prepare(`UPDATE daily_activity_entries SET village_id = NULL WHERE village_id = ? AND organization_id = ?`).run(villageId, orgId);
        db.prepare(`UPDATE form_submissions SET village_id = NULL WHERE village_id = ? AND organization_id = ?`).run(villageId, orgId);
        db.prepare(`UPDATE financial_transactions SET village_id = NULL WHERE village_id = ? AND organization_id = ?`).run(villageId, orgId);
        db.prepare(`UPDATE grants SET village_id = NULL WHERE village_id = ? AND organization_id = ?`).run(villageId, orgId);
        db.prepare(`UPDATE targets SET village_id = NULL WHERE village_id = ? AND organization_id = ?`).run(villageId, orgId);
        db.prepare(`DELETE FROM user_assignments WHERE village_id = ? AND organization_id = ?`).run(villageId, orgId);

        const delRes = db
          .prepare(`DELETE FROM villages WHERE id = ? AND organization_id = ?`)
          .run(villageId, orgId);
        if (Number(delRes.changes ?? 0) > 0) {
          deletedIds.push(villageId);
        }
      }

      if (deletedIds.length > 0) {
        db.prepare(
          `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
           VALUES (?, ?, ?, 'VILLAGES_BULK_DELETED', 'VILLAGE', ?, ?, ?)`
        ).run(
          uid('aud'),
          orgId,
          req.authUser!.id,
          deletedIds[0],
          JSON.stringify({ deletedCount: deletedIds.length, sampleIds: deletedIds.slice(0, 25) }),
          new Date().toISOString()
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    await flushCloudSqlSnapshotNow({ allowShrink: true });
    res.json({ ok: true, deletedCount: deletedIds.length, deletedIds });
  }
);

apiRouter.get('/projects', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!user.organizationId) {
    res.json({ projects: [], unrestricted: false });
    return;
  }

  const scope = getUserScopeFilter(user);
  let projects: unknown[] = [];

  if (scope.unrestricted) {
    projects = db
      .prepare(
        `SELECT p.id, p.organization_id AS organizationId, p.code, p.name, p.description,
                p.sector, p.donor_name AS donorName, p.start_date AS startDate, p.end_date AS endDate,
                p.total_budget AS totalBudget, p.currency, p.status, p.manager_id AS managerId,
                u.full_name AS managerName
         FROM projects p
         LEFT JOIN users u ON u.id = p.manager_id
         WHERE p.organization_id = ?
         ORDER BY p.created_at DESC`
      )
      .all(user.organizationId);
  } else if (scope.projectIds.length > 0) {
    const ph = scope.projectIds.map(() => '?').join(',');
    projects = db
      .prepare(
        `SELECT p.id, p.organization_id AS organizationId, p.code, p.name, p.description,
                p.sector, p.donor_name AS donorName, p.start_date AS startDate, p.end_date AS endDate,
                p.total_budget AS totalBudget, p.currency, p.status, p.manager_id AS managerId,
                u.full_name AS managerName
         FROM projects p
         LEFT JOIN users u ON u.id = p.manager_id
         WHERE p.organization_id = ? AND p.id IN (${ph})
         ORDER BY p.created_at DESC`
      )
      .all(user.organizationId, ...scope.projectIds);
  }

  res.json({ projects, unrestricted: scope.unrestricted });
});

apiRouter.post(
  '/projects',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const b = req.body ?? {};
    const code = String(b.code ?? '').trim().toUpperCase();
    const name = String(b.name ?? '').trim();

    if (!orgId || !db.prepare(`SELECT id FROM organizations WHERE id = ?`).get(orgId)) {
      res.status(400).json({ error: 'Your NGO workspace was not found. Please sign in again.' });
      return;
    }

    if (code.length < 2 || name.length < 2) {
      res.status(400).json({ error: 'Project code and name are required' });
      return;
    }

    const dup = db
      .prepare(`SELECT id FROM projects WHERE organization_id = ? AND code = ?`)
      .get(orgId, code);
    if (dup) {
      res.status(409).json({ error: 'Project code already exists' });
      return;
    }

    const rawManagerId = b.managerId ? String(b.managerId).trim() : null;
    const validManagerId =
      rawManagerId &&
      db.prepare(`SELECT id FROM users WHERE id = ? AND organization_id = ?`).get(rawManagerId, orgId)
        ? rawManagerId
        : null;

    const id = uid('prj');
    db.prepare(
      `INSERT INTO projects (id, organization_id, code, name, description, sector, donor_name, start_date, end_date, total_budget, currency, status, manager_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', 'ACTIVE', ?, ?)`
    ).run(
      id,
      orgId,
      code,
      name,
      b.description ? String(b.description).trim() : null,
      b.sector ? String(b.sector).trim() : null,
      b.donorName ? String(b.donorName).trim() : null,
      String(b.startDate || new Date().toISOString().slice(0, 10)),
      b.endDate ? String(b.endDate) : null,
      Number(b.totalBudget ?? 0) || 0,
      validManagerId,
      new Date().toISOString()
    );

    await flushCloudSqlSnapshotNow();
    res.status(201).json({ id, code, name });
  }
);

apiRouter.post(
  '/projects/bulk-delete',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    if (!orgId) {
      res.status(400).json({ error: 'Organization context required' });
      return;
    }

    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const cleanIds: string[] = Array.from(
      new Set<string>(rawIds.map((id: unknown) => String(id ?? '').trim()).filter(Boolean))
    );
    if (cleanIds.length === 0) {
      res.status(400).json({ error: 'Select at least one project to delete.' });
      return;
    }
    if (cleanIds.length > 500) {
      res.status(400).json({ error: 'Cannot delete more than 500 projects at once.' });
      return;
    }

    const deletedIds: string[] = [];
    db.exec('BEGIN');
    try {
      for (const projectId of cleanIds) {
        const existing = db
          .prepare(`SELECT id FROM projects WHERE id = ? AND organization_id = ?`)
          .get(projectId, orgId) as { id: string } | undefined;
        if (!existing) continue;

        db.prepare(`DELETE FROM daily_activity_entries WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
        db.prepare(`DELETE FROM form_submissions WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
        db.prepare(`DELETE FROM bulk_import_jobs WHERE form_id IN (SELECT id FROM form_templates WHERE project_id = ? AND organization_id = ?)`).run(projectId, orgId);
        db.prepare(`DELETE FROM dashboard_widgets WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
        db.prepare(`DELETE FROM form_templates WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
        db.prepare(`DELETE FROM financial_transactions WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
        db.prepare(`DELETE FROM grants WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
        db.prepare(`DELETE FROM targets WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
        db.prepare(`DELETE FROM user_assignments WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
        db.prepare(`DELETE FROM activities WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);

        const delRes = db
          .prepare(`DELETE FROM projects WHERE id = ? AND organization_id = ?`)
          .run(projectId, orgId);
        if (Number(delRes.changes ?? 0) > 0) {
          deletedIds.push(projectId);
        }
      }

      if (deletedIds.length > 0) {
        db.prepare(
          `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
           VALUES (?, ?, ?, 'PROJECTS_BULK_DELETED', 'PROJECT', ?, ?, ?)`
        ).run(
          uid('aud'),
          orgId,
          req.authUser!.id,
          deletedIds[0],
          JSON.stringify({ deletedCount: deletedIds.length, sampleIds: deletedIds.slice(0, 25) }),
          new Date().toISOString()
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    await flushCloudSqlSnapshotNow({ allowShrink: true });
    res.json({ ok: true, deletedCount: deletedIds.length, deletedIds });
  }
);

apiRouter.delete(
  '/projects/:id',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    const projectId = String(req.params.id ?? '').trim();
    if (!orgId || !projectId) {
      res.status(400).json({ error: 'Invalid project identifier' });
      return;
    }

    const existing = db
      .prepare(`SELECT id, code, name FROM projects WHERE id = ? AND organization_id = ?`)
      .get(projectId, orgId) as { id: string; code: string; name: string } | undefined;

    if (!existing) {
      res.json({ ok: true, deleted: true, alreadyRemoved: true, id: projectId });
      return;
    }

    db.exec('BEGIN');
    try {
      db.prepare(`DELETE FROM daily_activity_entries WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
      db.prepare(`DELETE FROM form_submissions WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
      db.prepare(`DELETE FROM bulk_import_jobs WHERE form_id IN (SELECT id FROM form_templates WHERE project_id = ? AND organization_id = ?)`).run(projectId, orgId);
      db.prepare(`DELETE FROM dashboard_widgets WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
      db.prepare(`DELETE FROM form_templates WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
      db.prepare(`DELETE FROM financial_transactions WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
      db.prepare(`DELETE FROM grants WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
      db.prepare(`DELETE FROM targets WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
      db.prepare(`DELETE FROM user_assignments WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);
      db.prepare(`DELETE FROM activities WHERE project_id = ? AND organization_id = ?`).run(projectId, orgId);

      const result = db
        .prepare(`DELETE FROM projects WHERE id = ? AND organization_id = ?`)
        .run(projectId, orgId);

      if (result.changes === 0) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      db.prepare(
        `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
         VALUES (?, ?, ?, 'PROJECT_DELETED', 'PROJECT', ?, ?, ?)`
      ).run(
        uid('aud'),
        orgId,
        req.authUser!.id,
        projectId,
        JSON.stringify({ code: existing.code, name: existing.name }),
        new Date().toISOString()
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    await flushCloudSqlSnapshotNow({ allowShrink: true });
    res.json({ ok: true, id: projectId });
  }
);

apiRouter.get('/activities', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!user.organizationId) {
    res.json({ activities: [] });
    return;
  }

  const scope = getUserScopeFilter(user);
  const all = db
    .prepare(
      `SELECT a.id, a.organization_id AS organizationId, a.project_id AS projectId,
              p.name AS projectName, a.code, a.name, a.unit, a.category
       FROM activities a
       JOIN projects p ON p.id = a.project_id
       WHERE a.organization_id = ?
       ORDER BY a.name`
    )
    .all(user.organizationId) as { projectId: string }[];

  const activities = scope.unrestricted
    ? all
    : all.filter((a) => scope.projectIds.includes(a.projectId));
  res.json({ activities });
});

apiRouter.post(
  '/activities',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const b = req.body ?? {};
    const projectId = String(b.projectId ?? '');
    const name = String(b.name ?? '').trim();

    if (!projectId || name.length < 2) {
      res.status(400).json({ error: 'Project and activity name are required' });
      return;
    }

    if (!db.prepare(`SELECT id FROM projects WHERE id = ? AND organization_id = ?`).get(projectId, orgId)) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const id = uid('act');
    db.prepare(
      `INSERT INTO activities (id, organization_id, project_id, code, name, unit, category)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      orgId,
      projectId,
      b.code ? String(b.code).trim().toUpperCase() : null,
      name,
      String(b.unit ?? 'Count').trim(),
      ['INPUT', 'ACTIVITY', 'OUTPUT', 'OUTCOME', 'IMPACT'].includes(String(b.category))
        ? String(b.category)
        : 'OUTPUT'
    );

    await flushCloudSqlSnapshotNow();
    res.status(201).json({ id, name });
  }
);

apiRouter.post(
  '/activities/bulk-delete',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    if (!orgId) {
      res.status(400).json({ error: 'Organization context required' });
      return;
    }

    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const cleanIds: string[] = Array.from(
      new Set<string>(rawIds.map((id: unknown) => String(id ?? '').trim()).filter(Boolean))
    );
    if (cleanIds.length === 0) {
      res.status(400).json({ error: 'Select at least one activity to delete.' });
      return;
    }
    if (cleanIds.length > 2000) {
      res.status(400).json({ error: 'Cannot delete more than 2,000 activities at once.' });
      return;
    }

    const deletedIds: string[] = [];
    db.exec('BEGIN');
    try {
      for (const activityId of cleanIds) {
        const existing = db
          .prepare(`SELECT id FROM activities WHERE id = ? AND organization_id = ?`)
          .get(activityId, orgId) as { id: string } | undefined;
        if (!existing) continue;

        db.prepare(`UPDATE daily_activity_entries SET activity_id = NULL WHERE activity_id = ? AND organization_id = ?`).run(activityId, orgId);
        db.prepare(`UPDATE form_submissions SET activity_id = NULL WHERE activity_id = ? AND organization_id = ?`).run(activityId, orgId);
        db.prepare(`UPDATE financial_transactions SET activity_id = NULL WHERE activity_id = ? AND organization_id = ?`).run(activityId, orgId);
        db.prepare(`UPDATE form_templates SET activity_id = NULL WHERE activity_id = ? AND organization_id = ?`).run(activityId, orgId);
        db.prepare(`UPDATE targets SET activity_id = NULL WHERE activity_id = ? AND organization_id = ?`).run(activityId, orgId);

        const delRes = db
          .prepare(`DELETE FROM activities WHERE id = ? AND organization_id = ?`)
          .run(activityId, orgId);
        if (Number(delRes.changes ?? 0) > 0) {
          deletedIds.push(activityId);
        }
      }

      if (deletedIds.length > 0) {
        db.prepare(
          `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
           VALUES (?, ?, ?, 'ACTIVITIES_BULK_DELETED', 'ACTIVITY', ?, ?, ?)`
        ).run(
          uid('aud'),
          orgId,
          req.authUser!.id,
          deletedIds[0],
          JSON.stringify({ deletedCount: deletedIds.length, sampleIds: deletedIds.slice(0, 25) }),
          new Date().toISOString()
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    await flushCloudSqlSnapshotNow({ allowShrink: true });
    res.json({ ok: true, deletedCount: deletedIds.length, deletedIds });
  }
);

apiRouter.patch(
  '/activities/:id',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    const activityId = String(req.params.id ?? '').trim();
    if (!orgId || !activityId) {
      res.status(400).json({ error: 'Invalid activity identifier' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT id, project_id AS projectId, name, unit, category
         FROM activities WHERE id = ? AND organization_id = ?`
      )
      .get(activityId, orgId) as
      | { id: string; projectId: string; name: string; unit: string; category: string }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Activity not found' });
      return;
    }

    const b = req.body ?? {};
    const projectId = b.projectId !== undefined ? String(b.projectId).trim() : existing.projectId;
    const name = b.name !== undefined ? String(b.name).trim() : existing.name;
    const unit = b.unit !== undefined ? String(b.unit).trim() || 'Count' : existing.unit;
    const rawCategory = b.category !== undefined ? String(b.category) : existing.category;
    const category = ['INPUT', 'ACTIVITY', 'OUTPUT', 'OUTCOME', 'IMPACT'].includes(rawCategory)
      ? rawCategory
      : existing.category;

    if (!projectId || name.length < 2) {
      res.status(400).json({ error: 'Project and activity name (min 2 chars) are required' });
      return;
    }

    if (
      !db
        .prepare(`SELECT id FROM projects WHERE id = ? AND organization_id = ?`)
        .get(projectId, orgId)
    ) {
      res.status(404).json({ error: 'Selected project not found' });
      return;
    }

    db.prepare(
      `UPDATE activities
       SET project_id = ?, name = ?, unit = ?, category = ?
       WHERE id = ? AND organization_id = ?`
    ).run(projectId, name, unit, category, activityId, orgId);

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'ACTIVITY_UPDATED', 'ACTIVITY', ?, ?, ?)`
    ).run(
      uid('aud'),
      orgId,
      req.authUser!.id,
      activityId,
      JSON.stringify({ projectId, name, unit, category }),
      new Date().toISOString()
    );

    await flushCloudSqlSnapshotNow();
    res.json({ ok: true, id: activityId, projectId, name, unit, category });
  }
);

apiRouter.delete(
  '/activities/:id',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    const activityId = String(req.params.id ?? '').trim();
    if (!orgId || !activityId) {
      res.status(400).json({ error: 'Invalid activity identifier' });
      return;
    }

    const existing = db
      .prepare(`SELECT id, project_id AS projectId, name FROM activities WHERE id = ? AND organization_id = ?`)
      .get(activityId, orgId) as { id: string; projectId: string; name: string } | undefined;

    if (!existing) {
      res.json({ ok: true, deleted: true, alreadyRemoved: true, id: activityId });
      return;
    }

    db.exec('BEGIN');
    try {
      db.prepare(`UPDATE daily_activity_entries SET activity_id = NULL WHERE activity_id = ? AND organization_id = ?`).run(activityId, orgId);
      db.prepare(`UPDATE form_submissions SET activity_id = NULL WHERE activity_id = ? AND organization_id = ?`).run(activityId, orgId);
      db.prepare(`UPDATE financial_transactions SET activity_id = NULL WHERE activity_id = ? AND organization_id = ?`).run(activityId, orgId);
      db.prepare(`UPDATE form_templates SET activity_id = NULL WHERE activity_id = ? AND organization_id = ?`).run(activityId, orgId);
      db.prepare(`UPDATE targets SET activity_id = NULL WHERE activity_id = ? AND organization_id = ?`).run(activityId, orgId);

      const result = db
        .prepare(`DELETE FROM activities WHERE id = ? AND organization_id = ?`)
        .run(activityId, orgId);

      if (result.changes === 0) {
        db.exec('ROLLBACK');
        res.status(404).json({ error: 'Activity not found' });
        return;
      }

      db.prepare(
        `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
         VALUES (?, ?, ?, 'ACTIVITY_DELETED', 'ACTIVITY', ?, ?, ?)`
      ).run(
        uid('aud'),
        orgId,
        req.authUser!.id,
        activityId,
        JSON.stringify({ projectId: existing.projectId, name: existing.name }),
        new Date().toISOString()
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    await flushCloudSqlSnapshotNow({ allowShrink: true });
    res.json({ ok: true, id: activityId });
  }
);

apiRouter.get('/targets', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!user.organizationId) {
    res.json({ targets: [] });
    return;
  }

  const scope = getUserScopeFilter(user);
  const rows = db
    .prepare(
      `SELECT t.*, p.name AS project_name, a.name AS activity_name, v.name AS village_name
       FROM targets t
       JOIN projects p ON p.id = t.project_id
       LEFT JOIN activities a ON a.id = t.activity_id
       LEFT JOIN villages v ON v.id = t.village_id
       WHERE t.organization_id = ?
       ORDER BY t.period_start DESC`
    )
    .all(user.organizationId) as Record<string, unknown>[];

  const targets = rows
    .filter((r) => scope.unrestricted || scope.projectIds.includes(String(r.project_id)))
    .map((r) => ({
      id: String(r.id),
      organizationId: String(r.organization_id),
      projectId: String(r.project_id),
      projectName: String(r.project_name),
      activityId: r.activity_id ? String(r.activity_id) : null,
      activityName: r.activity_name ? String(r.activity_name) : null,
      villageId: r.village_id ? String(r.village_id) : null,
      villageName: r.village_name ? String(r.village_name) : null,
      geoLevel: r.geo_level ? String(r.geo_level) : 'VILLAGE',
      level: String(r.level),
      title: String(r.title),
      unit: String(r.unit),
      targetQuantity: Number(r.target_quantity),
      targetBeneficiaries: Number(r.target_beneficiaries),
      periodStart: String(r.period_start),
      periodEnd: String(r.period_end),
    }));

  res.json({ targets });
});

apiRouter.post(
  '/targets',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const b = req.body ?? {};
    const projectId = String(b.projectId ?? '');
    const title = String(b.title ?? '').trim();

    if (!projectId || title.length < 2) {
      res.status(400).json({ error: 'Project and target title are required' });
      return;
    }

    if (
      !db
        .prepare(`SELECT id FROM projects WHERE id = ? AND organization_id = ?`)
        .get(projectId, orgId)
    ) {
      res.status(404).json({ error: 'Selected project not found' });
      return;
    }

    const periodStart = String(b.periodStart || '2026-01-01').trim();
    const periodEnd = String(b.periodEnd || '2026-12-31').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) {
      res.status(400).json({ error: 'Valid Period From and Period To dates (YYYY-MM-DD) are required' });
      return;
    }
    if (periodEnd < periodStart) {
      res.status(400).json({ error: 'Period To date must be on or after Period From date' });
      return;
    }

    const geoLevel = ['VILLAGE', 'TALUKA', 'DISTRICT', 'STATE'].includes(String(b.geoLevel ?? ''))
      ? String(b.geoLevel)
      : 'VILLAGE';

    const rawActivityId = b.activityId ? String(b.activityId).trim() : null;
    const validActivityId =
      rawActivityId &&
      db.prepare(`SELECT id FROM activities WHERE id = ? AND organization_id = ?`).get(rawActivityId, orgId)
        ? rawActivityId
        : null;
    const rawVillageId = b.villageId ? String(b.villageId).trim() : null;
    const validVillageId =
      rawVillageId &&
      db.prepare(`SELECT id FROM villages WHERE id = ? AND organization_id = ?`).get(rawVillageId, orgId)
        ? rawVillageId
        : null;

    const id = uid('tgt');
    db.prepare(
      `INSERT INTO targets (id, organization_id, project_id, activity_id, village_id, geo_level, level, title, unit, target_quantity, target_beneficiaries, period_start, period_end)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      orgId,
      projectId,
      validActivityId,
      validVillageId,
      geoLevel,
      ['INPUT', 'ACTIVITY', 'OUTPUT', 'OUTCOME', 'IMPACT'].includes(String(b.level))
        ? String(b.level)
        : 'OUTPUT',
      title,
      String(b.unit ?? 'Count').trim(),
      Number(b.targetQuantity ?? 0) || 0,
      Number(b.targetBeneficiaries ?? 0) || 0,
      periodStart,
      periodEnd
    );

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'TARGET_CREATED', 'TARGET', ?, ?, ?)`
    ).run(
      uid('aud'),
      orgId,
      req.authUser!.id,
      id,
      JSON.stringify({ projectId, title, geoLevel, periodStart, periodEnd }),
      new Date().toISOString()
    );

    await flushCloudSqlSnapshotNow();
    res.status(201).json({ id, title, geoLevel, periodStart, periodEnd });
  }
);

apiRouter.post(
  '/targets/bulk-delete',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    if (!orgId) {
      res.status(400).json({ error: 'Organization context required' });
      return;
    }

    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const cleanIds: string[] = Array.from(
      new Set<string>(rawIds.map((id: unknown) => String(id ?? '').trim()).filter(Boolean))
    );
    if (cleanIds.length === 0) {
      res.status(400).json({ error: 'Select at least one indicator target to delete.' });
      return;
    }
    if (cleanIds.length > 2000) {
      res.status(400).json({ error: 'Cannot delete more than 2,000 indicator targets at once.' });
      return;
    }

    const deletedIds: string[] = [];
    db.exec('BEGIN');
    try {
      for (const targetId of cleanIds) {
        const existing = db
          .prepare(`SELECT id FROM targets WHERE id = ? AND organization_id = ?`)
          .get(targetId, orgId) as { id: string } | undefined;
        if (!existing) continue;

        db.prepare(`DELETE FROM daily_activity_entries WHERE target_id = ? AND organization_id = ?`).run(targetId, orgId);
        const delRes = db
          .prepare(`DELETE FROM targets WHERE id = ? AND organization_id = ?`)
          .run(targetId, orgId);
        if (Number(delRes.changes ?? 0) > 0) {
          deletedIds.push(targetId);
        }
      }

      if (deletedIds.length > 0) {
        db.prepare(
          `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
           VALUES (?, ?, ?, 'TARGETS_BULK_DELETED', 'TARGET', ?, ?, ?)`
        ).run(
          uid('aud'),
          orgId,
          req.authUser!.id,
          deletedIds[0],
          JSON.stringify({ deletedCount: deletedIds.length, sampleIds: deletedIds.slice(0, 25) }),
          new Date().toISOString()
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    await flushCloudSqlSnapshotNow({ allowShrink: true });
    res.json({ ok: true, deletedCount: deletedIds.length, deletedIds });
  }
);

apiRouter.patch(
  '/targets/:id',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    const targetId = String(req.params.id ?? '').trim();
    if (!orgId || !targetId) {
      res.status(400).json({ error: 'Invalid target identifier' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT id, project_id AS projectId, activity_id AS activityId, village_id AS villageId,
                geo_level AS geoLevel, level, title, unit,
                target_quantity AS targetQuantity, target_beneficiaries AS targetBeneficiaries,
                period_start AS periodStart, period_end AS periodEnd
         FROM targets WHERE id = ? AND organization_id = ?`
      )
      .get(targetId, orgId) as
      | {
          id: string;
          projectId: string;
          activityId: string | null;
          villageId: string | null;
          geoLevel: string;
          level: string;
          title: string;
          unit: string;
          targetQuantity: number;
          targetBeneficiaries: number;
          periodStart: string;
          periodEnd: string;
        }
      | undefined;

    const b = req.body ?? {};
    const projectId = b.projectId !== undefined ? String(b.projectId).trim() : (existing?.projectId ?? '');
    const activityId =
      b.activityId !== undefined ? (String(b.activityId).trim() || null) : (existing?.activityId ?? null);
    const villageId =
      b.villageId !== undefined ? (String(b.villageId).trim() || null) : (existing?.villageId ?? null);
    const geoLevel =
      b.geoLevel !== undefined && ['VILLAGE', 'TALUKA', 'DISTRICT', 'STATE'].includes(String(b.geoLevel))
        ? String(b.geoLevel)
        : existing?.geoLevel || 'VILLAGE';
    const title = b.title !== undefined ? String(b.title).trim() : (existing?.title ?? '');
    const unit = b.unit !== undefined ? String(b.unit).trim() || 'Count' : (existing?.unit ?? 'Count');
    const rawLevel = b.level !== undefined ? String(b.level) : (existing?.level ?? 'OUTPUT');
    const level = ['INPUT', 'ACTIVITY', 'OUTPUT', 'OUTCOME', 'IMPACT'].includes(rawLevel)
      ? rawLevel
      : (existing?.level ?? 'OUTPUT');
    const targetQuantity =
      b.targetQuantity !== undefined ? Number(b.targetQuantity) : (existing?.targetQuantity ?? 0);
    const targetBeneficiaries =
      b.targetBeneficiaries !== undefined
        ? Number(b.targetBeneficiaries)
        : (existing?.targetBeneficiaries ?? 0);
    const periodStart =
      b.periodStart !== undefined ? String(b.periodStart).trim() : (existing?.periodStart ?? '');
    const periodEnd =
      b.periodEnd !== undefined ? String(b.periodEnd).trim() : (existing?.periodEnd ?? '');

    if (!existing) {
      const ownedElsewhere = db
        .prepare(`SELECT id FROM targets WHERE id = ? AND organization_id != ?`)
        .get(targetId, orgId) as { id: string } | undefined;
      if (ownedElsewhere) {
        res.status(404).json({ error: 'Indicator target not found' });
        return;
      }
    }

    if (!projectId || title.length < 2) {
      res.status(400).json({ error: 'Project and target title (min 2 chars) are required' });
      return;
    }
    if (
      !Number.isFinite(targetQuantity) ||
      targetQuantity < 0 ||
      !Number.isFinite(targetBeneficiaries) ||
      targetBeneficiaries < 0
    ) {
      res.status(400).json({ error: 'Target quantity and beneficiaries must be valid non-negative numbers' });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) {
      res.status(400).json({ error: 'Valid Period From and Period To dates (YYYY-MM-DD) are required' });
      return;
    }
    if (periodEnd < periodStart) {
      res.status(400).json({ error: 'Period To date must be on or after Period From date' });
      return;
    }

    if (
      !db
        .prepare(`SELECT id FROM projects WHERE id = ? AND organization_id = ?`)
        .get(projectId, orgId)
    ) {
      res.status(404).json({ error: 'Selected project not found' });
      return;
    }

    if (
      activityId &&
      !db
        .prepare(`SELECT id FROM activities WHERE id = ? AND project_id = ? AND organization_id = ?`)
        .get(activityId, projectId, orgId)
    ) {
      res.status(400).json({ error: 'Selected activity does not belong to the chosen project' });
      return;
    }

    if (
      villageId &&
      !db
        .prepare(`SELECT id FROM villages WHERE id = ? AND organization_id = ?`)
        .get(villageId, orgId)
    ) {
      res.status(400).json({ error: 'Selected village not found in this organization' });
      return;
    }

    if (existing) {
      db.prepare(
        `UPDATE targets
         SET project_id = ?, activity_id = ?, village_id = ?, geo_level = ?, level = ?, title = ?, unit = ?,
             target_quantity = ?, target_beneficiaries = ?, period_start = ?, period_end = ?
         WHERE id = ? AND organization_id = ?`
      ).run(
        projectId,
        activityId,
        villageId,
        geoLevel,
        level,
        title,
        unit,
        targetQuantity,
        targetBeneficiaries,
        periodStart,
        periodEnd,
        targetId,
        orgId
      );
    } else {
      db.prepare(
        `INSERT INTO targets
         (id, organization_id, project_id, activity_id, village_id, geo_level, level, title, unit,
          target_quantity, target_beneficiaries, period_start, period_end, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        targetId,
        orgId,
        projectId,
        activityId,
        villageId,
        geoLevel,
        level,
        title,
        unit,
        targetQuantity,
        targetBeneficiaries,
        periodStart,
        periodEnd,
        new Date().toISOString()
      );
    }

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'TARGET_UPDATED', 'TARGET', ?, ?, ?)`
    ).run(
      uid('aud'),
      orgId,
      req.authUser!.id,
      targetId,
      JSON.stringify({ projectId, activityId, villageId, geoLevel, level, title, targetQuantity, targetBeneficiaries, periodStart, periodEnd }),
      new Date().toISOString()
    );

    await flushCloudSqlSnapshotNow();
    res.json({ ok: true, id: targetId });
  }
);

apiRouter.delete(
  '/targets/:id',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    const targetId = String(req.params.id ?? '').trim();
    if (!orgId || !targetId) {
      res.status(400).json({ error: 'Invalid target identifier' });
      return;
    }

    const existing = db
      .prepare(`SELECT id, title, project_id FROM targets WHERE id = ? AND organization_id = ?`)
      .get(targetId, orgId) as { id: string; title: string; project_id: string } | undefined;

    if (!existing) {
      res.json({
        ok: true,
        deleted: true,
        alreadyRemoved: true,
        id: targetId,
        removedActivityEntriesCount: 0,
      });
      return;
    }

    const linkedEntries = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM daily_activity_entries WHERE target_id = ? AND organization_id = ?`
      )
      .get(targetId, orgId) as { cnt: number };

    db.prepare(`DELETE FROM daily_activity_entries WHERE target_id = ? AND organization_id = ?`).run(
      targetId,
      orgId
    );
    db.prepare(`DELETE FROM targets WHERE id = ? AND organization_id = ?`).run(targetId, orgId);

    db.prepare(
      `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
       VALUES (?, ?, ?, 'TARGET_DELETED', 'TARGET', ?, ?, ?)`
    ).run(
      uid('aud'),
      orgId,
      req.authUser!.id,
      targetId,
      JSON.stringify({
        title: existing.title,
        projectId: existing.project_id,
        removedActivityEntriesCount: Number(linkedEntries?.cnt ?? 0),
      }),
      new Date().toISOString()
    );

    await flushCloudSqlSnapshotNow({ allowShrink: true });
    res.json({
      deleted: true,
      id: targetId,
      title: existing.title,
      removedActivityEntriesCount: Number(linkedEntries?.cnt ?? 0),
    });
  }
);

apiRouter.post(
  '/workspace/master-bulk-import',
  requireRole(LEADERSHIP_ROLES),
  async (req: AuthedRequest, res) => {
    const orgId = req.authUser?.organizationId;
    if (!orgId || !db.prepare(`SELECT id FROM organizations WHERE id = ?`).get(orgId)) {
      res.status(400).json({ error: 'Your NGO workspace was not found. Please sign in again.' });
      return;
    }

    const b = req.body ?? {};
    const projectsInput = Array.isArray(b.projects) ? b.projects.slice(0, 2000) : [];
    const activitiesInput = Array.isArray(b.activities) ? b.activities.slice(0, 2000) : [];
    const geographyInput = Array.isArray(b.geography) ? b.geography.slice(0, 2000) : [];
    const targetsInput = Array.isArray(b.targets) ? b.targets.slice(0, 2000) : [];

    if (
      projectsInput.length === 0 &&
      activitiesInput.length === 0 &&
      geographyInput.length === 0 &&
      targetsInput.length === 0
    ) {
      res.status(400).json({ error: 'No valid rows found in the uploaded file.' });
      return;
    }

    const VALID_LEVELS = new Set(['INPUT', 'ACTIVITY', 'OUTPUT', 'OUTCOME', 'IMPACT']);
    const VALID_GEO = new Set(['VILLAGE', 'TALUKA', 'DISTRICT', 'STATE']);
    const now = new Date().toISOString();

    const summary = {
      projectsCreated: 0,
      projectsSkipped: 0,
      activitiesCreated: 0,
      activitiesSkipped: 0,
      districtsCreated: 0,
      talukasCreated: 0,
      villagesCreated: 0,
      villagesSkipped: 0,
      targetsCreated: 0,
      targetsSkipped: 0,
      errors: [] as { sheet: string; rowNumber: number; message: string }[],
    };

    db.exec('BEGIN');
    try {
      // Load existing lookup maps for this org
      const projectByCode = new Map<string, string>();
      const existingProjects = db
        .prepare(`SELECT id, code FROM projects WHERE organization_id = ?`)
        .all(orgId) as { id: string; code: string }[];
      for (const p of existingProjects) {
        projectByCode.set(p.code.trim().toUpperCase(), p.id);
      }

      // 1. Projects
      for (let i = 0; i < projectsInput.length; i++) {
        const row = projectsInput[i] as Record<string, unknown>;
        const rowNumber = Number(row.rowNumber) || i + 2;
        const code = String(row.code ?? '').trim().toUpperCase();
        const name = String(row.name ?? '').trim();
        if (code.length < 2 || name.length < 2) {
          summary.errors.push({
            sheet: 'Projects',
            rowNumber,
            message: 'Project Code and Project Name (min 2 chars) are required.',
          });
          continue;
        }
        if (projectByCode.has(code)) {
          summary.projectsSkipped += 1;
          continue;
        }
        const startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(row.startDate ?? ''))
          ? String(row.startDate)
          : now.slice(0, 10);
        const rawEnd = String(row.endDate ?? '').trim();
        const endDate = /^\d{4}-\d{2}-\d{2}$/.test(rawEnd) && rawEnd >= startDate ? rawEnd : null;
        const totalBudget = Math.max(0, Number(row.totalBudget ?? 0) || 0);
        const id = uid('prj');
        db.prepare(
          `INSERT INTO projects (id, organization_id, code, name, description, sector, donor_name, start_date, end_date, total_budget, currency, status, manager_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', 'ACTIVE', NULL, ?)`
        ).run(
          id,
          orgId,
          code,
          name,
          row.description ? String(row.description).trim() : null,
          row.sector ? String(row.sector).trim() : 'General',
          row.donorName ? String(row.donorName).trim() : null,
          startDate,
          endDate,
          totalBudget,
          now
        );
        projectByCode.set(code, id);
        summary.projectsCreated += 1;
      }

      // Build activity lookup map: `${projectId}::${lowerName}` -> activityId
      const activityByKey = new Map<string, string>();
      const existingActivities = db
        .prepare(`SELECT id, project_id, name FROM activities WHERE organization_id = ?`)
        .all(orgId) as { id: string; project_id: string; name: string }[];
      for (const a of existingActivities) {
        activityByKey.set(`${a.project_id}::${a.name.trim().toLowerCase()}`, a.id);
      }

      // 2. Activities
      for (let i = 0; i < activitiesInput.length; i++) {
        const row = activitiesInput[i] as Record<string, unknown>;
        const rowNumber = Number(row.rowNumber) || i + 2;
        const projectCode = String(row.projectCode ?? '').trim().toUpperCase();
        const name = String(row.name ?? '').trim();
        const projectId = projectByCode.get(projectCode);
        if (!projectId) {
          summary.errors.push({
            sheet: 'Activities',
            rowNumber,
            message: `Project code "${projectCode || '(empty)'}" not found in workspace.`,
          });
          continue;
        }
        if (name.length < 2) {
          summary.errors.push({
            sheet: 'Activities',
            rowNumber,
            message: 'Activity Name (min 2 chars) is required.',
          });
          continue;
        }
        const key = `${projectId}::${name.toLowerCase()}`;
        if (activityByKey.has(key)) {
          summary.activitiesSkipped += 1;
          continue;
        }
        const rawCat = String(row.category ?? 'OUTPUT').trim().toUpperCase();
        const category = VALID_LEVELS.has(rawCat) ? rawCat : 'OUTPUT';
        const id = uid('act');
        db.prepare(
          `INSERT INTO activities (id, organization_id, project_id, code, name, unit, category)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          orgId,
          projectId,
          row.code ? String(row.code).trim().toUpperCase() : null,
          name,
          String(row.unit ?? 'Count').trim() || 'Count',
          category
        );
        activityByKey.set(key, id);
        summary.activitiesCreated += 1;
      }

      // Build geography lookup maps
      const districtByName = new Map<string, string>();
      for (const d of db
        .prepare(`SELECT id, name FROM districts WHERE organization_id = ?`)
        .all(orgId) as { id: string; name: string }[]) {
        districtByName.set(d.name.trim().toLowerCase(), d.id);
      }

      const talukaByKey = new Map<string, string>();
      for (const t of db
        .prepare(`SELECT id, district_id, name FROM talukas WHERE organization_id = ?`)
        .all(orgId) as { id: string; district_id: string; name: string }[]) {
        talukaByKey.set(`${t.district_id}::${t.name.trim().toLowerCase()}`, t.id);
      }

      const villageByTalukaKey = new Map<string, string>();
      const villageByName = new Map<string, string>();
      for (const v of db
        .prepare(`SELECT id, taluka_id, name FROM villages WHERE organization_id = ?`)
        .all(orgId) as { id: string; taluka_id: string; name: string }[]) {
        villageByTalukaKey.set(`${v.taluka_id}::${v.name.trim().toLowerCase()}`, v.id);
        villageByName.set(v.name.trim().toLowerCase(), v.id);
      }

      // 3. Geography (District -> Taluka -> Village)
      for (let i = 0; i < geographyInput.length; i++) {
        const row = geographyInput[i] as Record<string, unknown>;
        const rowNumber = Number(row.rowNumber) || i + 2;
        const state = String(row.state ?? 'Maharashtra').trim() || 'Maharashtra';
        const districtName = String(row.districtName ?? '').trim();
        const talukaName = String(row.talukaName ?? '').trim();
        const villageName = String(row.villageName ?? '').trim();

        if (districtName.length < 2 || talukaName.length < 2 || villageName.length < 2) {
          summary.errors.push({
            sheet: 'Assigned Villages',
            rowNumber,
            message: 'District, Taluka, and Village names (min 2 chars each) are required.',
          });
          continue;
        }

        let districtId = districtByName.get(districtName.toLowerCase());
        if (!districtId) {
          districtId = uid('dist');
          db.prepare(
            `INSERT INTO districts (id, organization_id, name, state) VALUES (?, ?, ?, ?)`
          ).run(districtId, orgId, districtName, state);
          districtByName.set(districtName.toLowerCase(), districtId);
          summary.districtsCreated += 1;
        }

        const talKey = `${districtId}::${talukaName.toLowerCase()}`;
        let talukaId = talukaByKey.get(talKey);
        if (!talukaId) {
          talukaId = uid('tal');
          db.prepare(
            `INSERT INTO talukas (id, organization_id, district_id, name) VALUES (?, ?, ?, ?)`
          ).run(talukaId, orgId, districtId, talukaName);
          talukaByKey.set(talKey, talukaId);
          summary.talukasCreated += 1;
        }

        const vilKey = `${talukaId}::${villageName.toLowerCase()}`;
        if (villageByTalukaKey.has(vilKey)) {
          summary.villagesSkipped += 1;
          continue;
        }

        const lat =
          row.latitude !== null && row.latitude !== undefined && Number.isFinite(Number(row.latitude))
            ? Number(row.latitude)
            : 18.45;
        const lng =
          row.longitude !== null && row.longitude !== undefined && Number.isFinite(Number(row.longitude))
            ? Number(row.longitude)
            : 73.75;
        const pop =
          row.population !== null && row.population !== undefined && Number.isFinite(Number(row.population))
            ? Math.max(0, Math.round(Number(row.population)))
            : null;
        const hh =
          row.totalHouseholds !== null &&
          row.totalHouseholds !== undefined &&
          Number.isFinite(Number(row.totalHouseholds))
            ? Math.max(0, Math.round(Number(row.totalHouseholds)))
            : null;

        const villageId = uid('vil');
        db.prepare(
          `INSERT INTO villages (id, organization_id, district_id, taluka_id, name, latitude, longitude, population, total_households)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(villageId, orgId, districtId, talukaId, villageName, lat, lng, pop, hh);
        villageByTalukaKey.set(vilKey, villageId);
        villageByName.set(villageName.toLowerCase(), villageId);
        summary.villagesCreated += 1;
      }

      // 4. Indicators & Targets
      for (let i = 0; i < targetsInput.length; i++) {
        const row = targetsInput[i] as Record<string, unknown>;
        const rowNumber = Number(row.rowNumber) || i + 2;
        const projectCode = String(row.projectCode ?? '').trim().toUpperCase();
        const title = String(row.title ?? '').trim();
        const projectId = projectByCode.get(projectCode);

        if (!projectId) {
          summary.errors.push({
            sheet: 'Indicators & Targets',
            rowNumber,
            message: `Project code "${projectCode || '(empty)'}" not found in workspace.`,
          });
          continue;
        }
        if (title.length < 2) {
          summary.errors.push({
            sheet: 'Indicators & Targets',
            rowNumber,
            message: 'Indicator Title (min 2 chars) is required.',
          });
          continue;
        }

        const periodStart = /^\d{4}-\d{2}-\d{2}$/.test(String(row.periodStart ?? ''))
          ? String(row.periodStart)
          : '2026-04-01';
        const periodEnd = /^\d{4}-\d{2}-\d{2}$/.test(String(row.periodEnd ?? ''))
          ? String(row.periodEnd)
          : '2027-03-31';
        if (periodEnd < periodStart) {
          summary.errors.push({
            sheet: 'Indicators & Targets',
            rowNumber,
            message: `Period To (${periodEnd}) must be on or after Period From (${periodStart}).`,
          });
          continue;
        }

        const rawActName = row.activityName ? String(row.activityName).trim() : '';
        const activityId = rawActName
          ? (activityByKey.get(`${projectId}::${rawActName.toLowerCase()}`) ?? null)
          : null;

        const rawVillageName = row.villageName ? String(row.villageName).trim() : '';
        const villageId = rawVillageName
          ? (villageByName.get(rawVillageName.toLowerCase()) ?? null)
          : null;

        const rawLevel = String(row.level ?? 'OUTPUT').trim().toUpperCase();
        const level = VALID_LEVELS.has(rawLevel) ? rawLevel : 'OUTPUT';
        const rawGeo = String(row.geoLevel ?? 'VILLAGE').trim().toUpperCase();
        const geoLevel = VALID_GEO.has(rawGeo) ? rawGeo : 'VILLAGE';
        const unit = String(row.unit ?? 'Beneficiaries').trim() || 'Beneficiaries';
        const targetQuantity = Math.max(0, Number(row.targetQuantity ?? 0) || 0);
        const targetBeneficiaries = Math.max(0, Math.round(Number(row.targetBeneficiaries ?? 0) || 0));

        const targetId = uid('tgt');
        db.prepare(
          `INSERT INTO targets (id, organization_id, project_id, activity_id, village_id, geo_level, level, title, unit, target_quantity, target_beneficiaries, period_start, period_end)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          targetId,
          orgId,
          projectId,
          activityId,
          villageId,
          geoLevel,
          level,
          title,
          unit,
          targetQuantity,
          targetBeneficiaries,
          periodStart,
          periodEnd
        );
        summary.targetsCreated += 1;
      }

      db.prepare(
        `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
         VALUES (?, ?, ?, 'MASTER_DATA_BULK_IMPORTED', 'ORGANIZATION', ?, ?, ?)`
      ).run(uid('aud'), orgId, req.authUser!.id, orgId, JSON.stringify(summary), now);

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    await flushCloudSqlSnapshotNow();
    res.json({ ok: true, summary });
  }
);

// ==========================================
// 6. CUSTOM FORMS, EXCEL AUTO-GEN & TEMPLATES
// ==========================================

function hydrateForms(orgId: string, projectIdsFilter?: string[]) {
  const forms = db
    .prepare(
      `SELECT f.*, p.name AS project_name, p.code AS project_code, a.name AS activity_name,
              (SELECT COUNT(*) FROM form_submissions s WHERE s.form_id = f.id) AS submission_count
       FROM form_templates f
       JOIN projects p ON p.id = f.project_id
       LEFT JOIN activities a ON a.id = f.activity_id
       WHERE f.organization_id = ?
       ORDER BY f.created_at DESC`
    )
    .all(orgId) as Record<string, unknown>[];

  return forms
    .filter((f) =>
      projectIdsFilter
        ? Boolean(f.is_published) && projectIdsFilter.includes(String(f.project_id))
        : true
    )
    .map((f) => {
      const fields = db
        .prepare(`SELECT * FROM form_fields WHERE form_id = ? ORDER BY order_index ASC`)
        .all(String(f.id)) as Record<string, unknown>[];

      const widgets = db
        .prepare(`SELECT * FROM dashboard_widgets WHERE form_id = ? ORDER BY sort_order ASC`)
        .all(String(f.id)) as Record<string, unknown>[];

      return {
        id: String(f.id),
        organizationId: String(f.organization_id),
        projectId: String(f.project_id),
        projectName: String(f.project_name),
        projectCode: String(f.project_code),
        activityId: f.activity_id ? String(f.activity_id) : null,
        activityName: f.activity_name ? String(f.activity_name) : null,
        title: String(f.title),
        description: f.description ? String(f.description) : null,
        version: Number(f.version),
        isPublished: Boolean(f.is_published),
        sourceType: String(f.source_type),
        createdAt: String(f.created_at),
        submissionCount: Number(f.submission_count ?? 0),
        fields: fields.map((fld) => ({
          id: String(fld.id),
          fieldKey: String(fld.field_key),
          label: String(fld.label),
          fieldType: String(fld.field_type),
          placeholder: fld.placeholder ? String(fld.placeholder) : null,
          helpText: fld.help_text ? String(fld.help_text) : null,
          sectionTitle: fld.section_title ? String(fld.section_title) : null,
          isRequired: Boolean(fld.is_required),
          orderIndex: Number(fld.order_index),
          optionsJson: fld.options_json ? JSON.parse(String(fld.options_json)) : null,
        })),
        widgets: widgets.map((w) => ({
          id: String(w.id),
          organizationId: String(w.organization_id),
          projectId: w.project_id ? String(w.project_id) : null,
          formId: String(w.form_id),
          title: String(w.title),
          widgetType: String(w.widget_type),
          metricCategory: String(w.metric_category),
          metricFieldKey: String(w.metric_field_key),
          aggregation: String(w.aggregation),
          groupByFieldKey: w.group_by_field_key ? String(w.group_by_field_key) : null,
          targetValue: w.target_value !== null ? Number(w.target_value) : null,
        })),
      };
    });
}

apiRouter.get('/forms', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!user.organizationId) {
    res.json({ forms: [] });
    return;
  }

  const scope = getUserScopeFilter(user);
  const forms = hydrateForms(
    user.organizationId,
    scope.unrestricted ? undefined : scope.projectIds
  );
  res.json({ forms });
});

apiRouter.post(
  '/forms/excel-preview',
  requireRole(LEADERSHIP_ROLES),
  (req: AuthedRequest, res) => {
    const base64 = String(req.body?.base64 ?? '');
    if (!base64) {
      res.status(400).json({ error: 'Spreadsheet content is required' });
      return;
    }
    try {
      const buf = Buffer.from(base64, 'base64');
      if (buf.byteLength > 10 * 1024 * 1024) {
        res.status(400).json({ error: 'File exceeds 10MB limit' });
        return;
      }
      const preview = parseExcelBufferToFields(
        buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      );
      res.json(preview);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to parse spreadsheet',
      });
    }
  }
);

apiRouter.post(
  '/forms',
  requireRole(LEADERSHIP_ROLES),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const b = req.body ?? {};
    const title = String(b.title ?? '').trim();
    let projectId = String(b.projectId ?? '').trim();
    const fields = Array.isArray(b.fields) ? b.fields : [];
    const widgets = Array.isArray(b.widgets) ? b.widgets : [];

    if (title.length < 2 || fields.length === 0) {
      res.status(400).json({ error: 'Form title and at least one field are required' });
      return;
    }

    let resolvedProject =
      projectId && projectId !== 'general'
        ? (db
            .prepare(`SELECT id, name FROM projects WHERE id = ? AND organization_id = ?`)
            .get(projectId, orgId) as { id: string; name: string } | undefined)
        : undefined;

    if (!resolvedProject && (!projectId || projectId === 'general')) {
      const firstExisting = db
        .prepare(`SELECT id, name FROM projects WHERE organization_id = ? ORDER BY created_at ASC LIMIT 1`)
        .get(orgId) as { id: string; name: string } | undefined;
      if (firstExisting) {
        resolvedProject = firstExisting;
      } else {
        const defaultProjectId = uid('prj');
        const today = new Date().toISOString().slice(0, 10);
        const createdAtNow = new Date().toISOString();
        const codeExists = db
          .prepare(`SELECT id FROM projects WHERE organization_id = ? AND code = 'GEN-001'`)
          .get(orgId);
        const defaultCode = codeExists
          ? `GEN-${Date.now().toString(36).slice(-4).toUpperCase()}`
          : 'GEN-001';
        db.prepare(
          `INSERT INTO projects (id, organization_id, code, name, description, sector, donor_name, start_date, total_budget, currency, status, created_at)
           VALUES (?, ?, ?, 'General Program', 'Default program auto-created for custom forms and data uploads', 'Multi-Sector', 'General Fund', ?, 0, 'INR', 'ACTIVE', ?)`
        ).run(defaultProjectId, orgId, defaultCode, today, createdAtNow);
        resolvedProject = { id: defaultProjectId, name: 'General Program' };
      }
    }

    if (!resolvedProject) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    projectId = resolvedProject.id;

    const keys = fields.map((f: { fieldKey: string }) => String(f.fieldKey));
    if (new Set(keys).size !== keys.length) {
      res.status(400).json({ error: 'Duplicate field keys detected' });
      return;
    }

    const rawActivityId = b.activityId ? String(b.activityId) : null;
    const validActivityId =
      rawActivityId &&
      db.prepare(`SELECT id FROM activities WHERE id = ? AND organization_id = ?`).get(rawActivityId, orgId)
        ? rawActivityId
        : null;

    const formId = uid('frm');
    const now = new Date().toISOString();

    db.exec('BEGIN');
    try {
      db.prepare(
        `INSERT INTO form_templates (id, organization_id, project_id, activity_id, title, description, version, is_published, source_type, created_by_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
      ).run(
        formId,
        orgId,
        projectId,
        validActivityId,
        title,
        b.description ? String(b.description).trim() : null,
        b.isPublished !== false ? 1 : 0,
        b.sourceType === 'EXCEL_IMPORT' ? 'EXCEL_IMPORT' : 'BUILDER',
        req.authUser!.id,
        now
      );

      fields.forEach((f: FormField, idx: number) => {
        db.prepare(
          `INSERT INTO form_fields (id, form_id, field_key, label, field_type, placeholder, help_text, section_title, is_required, order_index, options_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          uid('fld'),
          formId,
          String(f.fieldKey),
          String(f.label).trim(),
          String(f.fieldType),
          f.placeholder ? String(f.placeholder).trim() : null,
          f.helpText ? String(f.helpText).trim() : null,
          f.sectionTitle ? String(f.sectionTitle).trim() : null,
          f.isRequired ? 1 : 0,
          idx,
          Array.isArray(f.optionsJson) && f.optionsJson.length > 0
            ? JSON.stringify(f.optionsJson)
            : null
        );
      });

      widgets.forEach((w: Record<string, unknown>, idx: number) => {
        db.prepare(
          `INSERT INTO dashboard_widgets (id, organization_id, project_id, form_id, title, widget_type, metric_category, metric_field_key, aggregation, group_by_field_key, target_value, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          uid('wid'),
          orgId,
          projectId,
          formId,
          String(w.title ?? 'Widget').trim(),
          String(w.widgetType ?? 'KPI_CARD'),
          String(w.metricCategory ?? 'OUTPUT'),
          String(w.metricFieldKey ?? '_count'),
          String(w.aggregation ?? 'SUM'),
          w.groupByFieldKey ? String(w.groupByFieldKey) : null,
          w.targetValue !== null && w.targetValue !== undefined && w.targetValue !== ''
            ? Number(w.targetValue)
            : null,
          idx
        );
      });

      db.exec('COMMIT');
      res.status(201).json({
        id: formId,
        title,
        projectId: resolvedProject.id,
        projectName: resolvedProject.name,
      });
    } catch (err) {
      db.exec('ROLLBACK');
      console.error('Create form error:', err);
      res.status(500).json({ error: 'Failed to create form' });
    }
  }
);

apiRouter.patch(
  '/forms/:id',
  requireRole(LEADERSHIP_ROLES),
  (req: AuthedRequest, res) => {
    const orgId = req.authUser!.organizationId!;
    const { id } = req.params;
    const existing = db
      .prepare(`SELECT * FROM form_templates WHERE id = ? AND organization_id = ?`)
      .get(id, orgId) as Record<string, unknown> | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Form not found' });
      return;
    }

    const b = req.body ?? {};
    const fields = Array.isArray(b.fields) ? b.fields : null;
    const widgets = Array.isArray(b.widgets) ? b.widgets : null;

    db.exec('BEGIN');
    try {
      db.prepare(
        `UPDATE form_templates SET
          title = COALESCE(?, title),
          description = COALESCE(?, description),
          is_published = COALESCE(?, is_published),
          version = version + 1
         WHERE id = ? AND organization_id = ?`
      ).run(
        b.title ? String(b.title).trim() : null,
        b.description !== undefined ? String(b.description ?? '').trim() || null : null,
        b.isPublished !== undefined ? (b.isPublished ? 1 : 0) : null,
        id,
        orgId
      );

      if (fields) {
        db.prepare(`DELETE FROM form_fields WHERE form_id = ?`).run(id);
        fields.forEach((f: FormField, idx: number) => {
          db.prepare(
            `INSERT INTO form_fields (id, form_id, field_key, label, field_type, placeholder, help_text, section_title, is_required, order_index, options_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            uid('fld'),
            id,
            String(f.fieldKey),
            String(f.label).trim(),
            String(f.fieldType),
            f.placeholder ? String(f.placeholder).trim() : null,
            f.helpText ? String(f.helpText).trim() : null,
            f.sectionTitle ? String(f.sectionTitle).trim() : null,
            f.isRequired ? 1 : 0,
            idx,
            Array.isArray(f.optionsJson) && f.optionsJson.length > 0
              ? JSON.stringify(f.optionsJson)
              : null
          );
        });
      }

      if (widgets) {
        db.prepare(`DELETE FROM dashboard_widgets WHERE form_id = ?`).run(id);
        widgets.forEach((w: Record<string, unknown>, idx: number) => {
          db.prepare(
            `INSERT INTO dashboard_widgets (id, organization_id, project_id, form_id, title, widget_type, metric_category, metric_field_key, aggregation, group_by_field_key, target_value, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            uid('wid'),
            orgId,
            String(existing.project_id),
            id,
            String(w.title ?? 'Widget').trim(),
            String(w.widgetType ?? 'KPI_CARD'),
            String(w.metricCategory ?? 'OUTPUT'),
            String(w.metricFieldKey ?? '_count'),
            String(w.aggregation ?? 'SUM'),
            w.groupByFieldKey ? String(w.groupByFieldKey) : null,
            w.targetValue !== null && w.targetValue !== undefined && w.targetValue !== ''
              ? Number(w.targetValue)
              : null,
            idx
          );
        });
      }

      db.exec('COMMIT');
      res.json({ updated: true });
    } catch (err) {
      db.exec('ROLLBACK');
      console.error('Update form error:', err);
      res.status(500).json({ error: 'Failed to update form' });
    }
  }
);

apiRouter.get('/forms/:id/template', requireAuth, (req: AuthedRequest, res) => {
  const orgId = req.authUser!.organizationId!;
  const forms = hydrateForms(orgId);
  const form = forms.find((f) => f.id === req.params.id);
  if (!form) {
    res.status(404).json({ error: 'Form not found' });
    return;
  }

  const buffer = buildExcelTemplate(form.title, form.fields as FormField[]);
  const filename = form.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-template.xlsx';

  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(Buffer.from(buffer));
});

// ==========================================
// 7. SUBMISSIONS, OFFLINE SYNC, BULK UPLOAD & APPROVALS
// ==========================================

apiRouter.get('/submissions', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!user.organizationId) {
    res.json({ submissions: [] });
    return;
  }

  const mode = String(req.query.mode ?? 'all'); // 'all' | 'review' | 'mine'
  const statusFilter = String(req.query.status ?? 'ALL');
  const scope = getUserScopeFilter(user);

  const allUsers = (
    db
      .prepare(`SELECT id, reporting_to_id FROM users WHERE organization_id = ?`)
      .all(user.organizationId) as { id: string; reporting_to_id: string | null }[]
  ).map((u) => ({ id: u.id, reportingToId: u.reporting_to_id }));

  const subordinateIds = getSubordinateIds(allUsers, user.id);

  const rows = db
    .prepare(
      `SELECT s.*, f.title AS form_title, p.name AS project_name, a.name AS activity_name,
              v.name AS village_name, t.name AS taluka_name, d.name AS district_name,
              su.full_name AS submitted_by_name, ru.full_name AS reviewed_by_name
       FROM form_submissions s
       JOIN form_templates f ON f.id = s.form_id
       JOIN projects p ON p.id = s.project_id
       LEFT JOIN activities a ON a.id = s.activity_id
       LEFT JOIN villages v ON v.id = s.village_id
       LEFT JOIN talukas t ON t.id = v.taluka_id
       LEFT JOIN districts d ON d.id = v.district_id
       JOIN users su ON su.id = s.submitted_by_id
       LEFT JOIN users ru ON ru.id = s.reviewed_by_id
       WHERE s.organization_id = ?
       ORDER BY s.collected_at DESC`
    )
    .all(user.organizationId) as Record<string, unknown>[];

  const submissions = rows
    .filter((r) => {
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (mode === 'mine') return String(r.submitted_by_id) === user.id;
      if (mode === 'review') {
        if (user.role === 'NGO_ADMIN' || user.role === 'DIRECTOR') return true;
        if (!user.isReportingOfficer) return false;
        return subordinateIds.includes(String(r.submitted_by_id));
      }
      if (!scope.unrestricted) {
        if (!scope.projectIds.includes(String(r.project_id))) return false;
        if (r.village_id && !scope.villageIds.includes(String(r.village_id))) return false;
      }
      return true;
    })
    .map((r) => ({
      id: String(r.id),
      clientSubmissionId: r.client_submission_id ? String(r.client_submission_id) : null,
      organizationId: String(r.organization_id),
      formId: String(r.form_id),
      formTitle: String(r.form_title),
      projectId: String(r.project_id),
      projectName: String(r.project_name),
      activityId: r.activity_id ? String(r.activity_id) : null,
      activityName: r.activity_name ? String(r.activity_name) : null,
      villageId: r.village_id ? String(r.village_id) : null,
      villageName: r.village_name ? String(r.village_name) : null,
      talukaName: r.taluka_name ? String(r.taluka_name) : null,
      districtName: r.district_name ? String(r.district_name) : null,
      submittedById: String(r.submitted_by_id),
      submittedByName: String(r.submitted_by_name),
      reviewedById: r.reviewed_by_id ? String(r.reviewed_by_id) : null,
      reviewedByName: r.reviewed_by_name ? String(r.reviewed_by_name) : null,
      status: String(r.status),
      dataJson: JSON.parse(String(r.data_json || '{}')),
      beneficiaryCount: Number(r.beneficiary_count ?? 0),
      gpsLat: r.gps_lat !== null ? Number(r.gps_lat) : null,
      gpsLng: r.gps_lng !== null ? Number(r.gps_lng) : null,
      collectedAt: String(r.collected_at),
      syncedAt: r.synced_at ? String(r.synced_at) : null,
      reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
      reviewNotes: r.review_notes ? String(r.review_notes) : null,
    }));

  res.json({ submissions });
});

apiRouter.post('/submissions/sync', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!user.organizationId) {
    res.status(403).json({ error: 'Organization required' });
    return;
  }

  const items = Array.isArray(req.body?.submissions) ? req.body.submissions : [];
  if (items.length === 0) {
    res.status(400).json({ error: 'No submissions provided to sync' });
    return;
  }

  const syncedIds: string[] = [];
  const skippedIds: string[] = [];
  const errors: { clientSubmissionId: string; message: string }[] = [];
  const now = new Date().toISOString();

  for (const item of items) {
    const clientSubmissionId = String(item.clientSubmissionId ?? item.clientUuid ?? '').trim();
    const formId = String(item.formId ?? '').trim();
    const rawVillageId = item.villageId ? String(item.villageId).trim() : null;
    const villageId =
      rawVillageId &&
      db.prepare(`SELECT id FROM villages WHERE id = ? AND organization_id = ?`).get(rawVillageId, user.organizationId)
        ? rawVillageId
        : null;
    const dataJson =
      item.dataJson && typeof item.dataJson === 'object' ? item.dataJson : {};

    if (!clientSubmissionId || !formId) {
      errors.push({ clientSubmissionId: clientSubmissionId || 'unknown', message: 'Missing formId or clientSubmissionId' });
      continue;
    }

    const dup = db
      .prepare(
        `SELECT id FROM form_submissions WHERE organization_id = ? AND client_submission_id = ?`
      )
      .get(user.organizationId, clientSubmissionId);
    if (dup) {
      skippedIds.push(clientSubmissionId);
      continue;
    }

    const form = db
      .prepare(`SELECT id, project_id, activity_id FROM form_templates WHERE id = ? AND organization_id = ?`)
      .get(formId, user.organizationId) as { id: string; project_id: string; activity_id: string | null } | undefined;

    if (!form) {
      errors.push({ clientSubmissionId, message: 'Form not found' });
      continue;
    }

    if (!assertStaffAreaAccess(user, form.project_id, villageId)) {
      errors.push({ clientSubmissionId, message: 'Forbidden: Village/Project outside your assignment' });
      continue;
    }

    const rawBen = Number(
      item.beneficiaryCount ??
        dataJson.beneficiaries_reached ??
        dataJson.shg_members_trained ??
        dataJson.households_connected ??
        0
    );
    const beneficiaryCount = Number.isFinite(rawBen) ? Math.max(0, Math.trunc(rawBen)) : 0;

    try {
      db.prepare(
        `INSERT INTO form_submissions (id, client_submission_id, organization_id, form_id, project_id, activity_id, village_id, submitted_by_id, status, data_json, beneficiary_count, gps_lat, gps_lng, collected_at, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SUBMITTED', ?, ?, ?, ?, ?, ?)`
      ).run(
        uid('sub'),
        clientSubmissionId,
        user.organizationId,
        form.id,
        form.project_id,
        form.activity_id,
        villageId,
        user.id,
        JSON.stringify(dataJson),
        beneficiaryCount,
        item.gpsLat !== undefined && item.gpsLat !== null ? Number(item.gpsLat) : null,
        item.gpsLng !== undefined && item.gpsLng !== null ? Number(item.gpsLng) : null,
        String(item.collectedAt || now),
        now
      );
      syncedIds.push(clientSubmissionId);
    } catch (err) {
      errors.push({
        clientSubmissionId,
        message: err instanceof Error ? err.message : 'Failed to save submission',
      });
    }
  }

  res.json({ syncedIds, skippedIds, errors });
});

apiRouter.post('/submissions/bulk', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = user.organizationId;
  if (!orgId) {
    res.status(403).json({ error: 'Organization required' });
    return;
  }

  const formId = String(req.body?.formId ?? '').trim();
  const fileName = String(req.body?.fileName ?? 'upload.xlsx');
  const base64 = String(req.body?.base64 ?? '');

  if (!formId || !base64) {
    res.status(400).json({ error: 'formId and spreadsheet file are required' });
    return;
  }

  const forms = hydrateForms(orgId);
  const form = forms.find((f) => f.id === formId);
  if (!form) {
    res.status(404).json({ error: 'Form not found' });
    return;
  }

  if (!assertStaffAreaAccess(user, form.projectId)) {
    res.status(403).json({ error: 'Forbidden: Not assigned to this project' });
    return;
  }

  try {
    const buf = Buffer.from(base64, 'base64');
    if (buf.byteLength > 10 * 1024 * 1024) {
      res.status(400).json({ error: 'File exceeds 10MB limit' });
      return;
    }

    const parsed = validateBulkRows(
      buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      form.fields as FormField[]
    );

    const villageRows = db
      .prepare(`SELECT id, name FROM villages WHERE organization_id = ?`)
      .all(orgId) as { id: string; name: string }[];
    const villageLookup = new Map(villageRows.map((v) => [v.name.trim().toLowerCase(), v.id]));

    const accepted: { villageId: string | null; collectedAt: string; dataJson: Record<string, unknown>; benCount: number }[] = [];
    const allErrors = [...parsed.errors];

    for (const row of parsed.validRows) {
      let villageId: string | null = null;
      if (row.villageName) {
        villageId = villageLookup.get(row.villageName.toLowerCase()) ?? null;
        if (!villageId) {
          allErrors.push({ rowNumber: row.rowNumber, message: `Village "${row.villageName}" not found` });
          continue;
        }
        if (!assertStaffAreaAccess(user, form.projectId, villageId)) {
          allErrors.push({ rowNumber: row.rowNumber, message: `Access denied for village "${row.villageName}"` });
          continue;
        }
      }

      const rawBen = Number(
        row.dataJson.beneficiaries_reached ??
          row.dataJson.shg_members_trained ??
          row.dataJson.households_connected ??
          0
      );
      accepted.push({
        villageId,
        collectedAt: row.collectedAt,
        dataJson: row.dataJson,
        benCount: Number.isFinite(rawBen) ? Math.max(0, Math.trunc(rawBen)) : 0,
      });
    }

    const jobId = uid('job');
    const now = new Date().toISOString();

    db.exec('BEGIN');
    try {
      db.prepare(
        `INSERT INTO bulk_import_jobs (id, organization_id, form_id, uploaded_by_id, file_name, total_rows, success_rows, failed_rows, error_log_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        jobId,
        orgId,
        form.id,
        user.id,
        fileName,
        parsed.totalRows,
        accepted.length,
        allErrors.length,
        JSON.stringify(allErrors.slice(0, 50)),
        accepted.length === 0 && allErrors.length > 0 ? 'FAILED' : 'COMPLETED',
        now
      );

      for (const rec of accepted) {
        db.prepare(
          `INSERT INTO form_submissions (id, client_submission_id, organization_id, form_id, project_id, activity_id, village_id, submitted_by_id, bulk_import_job_id, status, data_json, beneficiary_count, collected_at, synced_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUBMITTED', ?, ?, ?, ?)`
        ).run(
          uid('sub'),
          uid('bulk'),
          orgId,
          form.id,
          form.projectId,
          form.activityId,
          rec.villageId,
          user.id,
          jobId,
          JSON.stringify(rec.dataJson),
          rec.benCount,
          rec.collectedAt,
          now
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    res.json({
      summary: {
        totalRows: parsed.totalRows,
        successRows: accepted.length,
        failedRows: allErrors.length,
        errors: allErrors,
      },
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Bulk upload failed',
    });
  }
});

apiRouter.patch('/submissions/:id/review', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  const orgId = user.organizationId!;
  const { id } = req.params;

  if (!user.isReportingOfficer && user.role !== 'NGO_ADMIN' && user.role !== 'DIRECTOR') {
    res.status(403).json({ error: 'Only Reporting Officers or Directors can verify submissions' });
    return;
  }

  const sub = db
    .prepare(`SELECT * FROM form_submissions WHERE id = ? AND organization_id = ?`)
    .get(id, orgId) as Record<string, unknown> | undefined;

  if (!sub) {
    res.status(404).json({ error: 'Submission not found' });
    return;
  }

  if (user.role !== 'NGO_ADMIN' && user.role !== 'DIRECTOR') {
    const allUsers = (
      db
        .prepare(`SELECT id, reporting_to_id FROM users WHERE organization_id = ?`)
        .all(orgId) as { id: string; reporting_to_id: string | null }[]
    ).map((u) => ({ id: u.id, reportingToId: u.reporting_to_id }));
    const subs = getSubordinateIds(allUsers, user.id);
    if (!subs.includes(String(sub.submitted_by_id))) {
      res.status(403).json({ error: 'You can only review submissions from your subordinates' });
      return;
    }
  }

  const status = String(req.body?.status ?? '');
  if (!['APPROVED', 'REJECTED', 'REVISION_REQUESTED'].includes(status)) {
    res.status(400).json({ error: 'Invalid review status' });
    return;
  }

  const updatedDataJson =
    req.body?.dataJson && typeof req.body.dataJson === 'object'
      ? req.body.dataJson
      : JSON.parse(String(sub.data_json || '{}'));

  const rawBen = Number(
    updatedDataJson.beneficiaries_reached ??
      updatedDataJson.shg_members_trained ??
      updatedDataJson.households_connected ??
      sub.beneficiary_count ??
      0
  );

  db.prepare(
    `UPDATE form_submissions SET
      status = ?, reviewed_by_id = ?, reviewed_at = ?, review_notes = ?,
      data_json = ?, beneficiary_count = ?
     WHERE id = ? AND organization_id = ?`
  ).run(
    status,
    user.id,
    new Date().toISOString(),
    req.body?.reviewNotes ? String(req.body.reviewNotes).trim() : null,
    JSON.stringify(updatedDataJson),
    Number.isFinite(rawBen) ? Math.max(0, Math.trunc(rawBen)) : 0,
    id,
    orgId
  );

  res.json({ updated: true, status });
});

// ==========================================
// 8. FINANCE MODULE (STRICT FINANCE ROLES ONLY)
// ==========================================

apiRouter.get('/finance', requireFinanceAccess, (req: AuthedRequest, res) => {
  const orgId = req.authUser!.organizationId!;
  const projectId = String(req.query.projectId ?? 'ALL');

  const rows = db
    .prepare(
      `SELECT f.*, p.name AS project_name, p.code AS project_code, a.name AS activity_name,
              u.full_name AS recorded_by_name, g.name AS grant_name, v.name AS village_name,
              ap.full_name AS approved_by_name
       FROM financial_transactions f
       JOIN projects p ON p.id = f.project_id
       LEFT JOIN activities a ON a.id = f.activity_id
       LEFT JOIN grants g ON g.id = f.grant_id
       LEFT JOIN villages v ON v.id = f.village_id
       LEFT JOIN users ap ON ap.id = f.approved_by_id
       JOIN users u ON u.id = f.recorded_by_id
       WHERE f.organization_id = ?
       ORDER BY f.transaction_date DESC`
    )
    .all(orgId) as Record<string, unknown>[];

  const transactions = rows
    .filter((r) => projectId === 'ALL' || String(r.project_id) === projectId)
    .map((r) => ({
      id: String(r.id),
      organizationId: String(r.organization_id),
      projectId: String(r.project_id),
      projectName: `${r.project_code} — ${r.project_name}`,
      activityId: r.activity_id ? String(r.activity_id) : null,
      activityName: r.activity_name ? String(r.activity_name) : null,
      grantId: r.grant_id ? String(r.grant_id) : null,
      grantName: r.grant_name ? String(r.grant_name) : null,
      budgetHead: r.budget_head ? String(r.budget_head) : String(r.category),
      ucCategory: r.uc_category ? String(r.uc_category) : null,
      fundType: r.fund_type ? String(r.fund_type) : 'RESTRICTED',
      villageId: r.village_id ? String(r.village_id) : null,
      villageName: r.village_name ? String(r.village_name) : null,
      districtId: r.district_id ? String(r.district_id) : null,
      paymentMode: r.payment_mode ? String(r.payment_mode) : null,
      receiptUrl: r.receipt_url ? String(r.receipt_url) : null,
      approvedById: r.approved_by_id ? String(r.approved_by_id) : null,
      approvedByName: r.approved_by_name ? String(r.approved_by_name) : null,
      type: String(r.type),
      category: String(r.category),
      amount: Number(r.amount),
      currency: String(r.currency),
      transactionDate: String(r.transaction_date),
      voucherNumber: r.voucher_number ? String(r.voucher_number) : null,
      vendorOrDonor: r.vendor_or_donor ? String(r.vendor_or_donor) : null,
      description: r.description ? String(r.description) : null,
      recordedById: String(r.recorded_by_id),
      recordedByName: String(r.recorded_by_name),
      status: String(r.status),
    }));

  const budgets = db
    .prepare(
      `SELECT p.id, p.code, p.name, p.total_budget AS totalBudget,
              COALESCE((SELECT SUM(f.amount) FROM financial_transactions f WHERE f.project_id = p.id AND f.type IN ('INCOME', 'FUND_GRANT') AND f.status != 'REJECTED'), 0) AS totalFundsReceived,
              COALESCE((SELECT SUM(f.amount) FROM financial_transactions f WHERE f.project_id = p.id AND f.type = 'EXPENDITURE' AND f.status != 'REJECTED'), 0) AS totalExpenditure
       FROM projects p
       WHERE p.organization_id = ?`
    )
    .all(orgId);

  res.json({ transactions, budgets });
});

apiRouter.post('/finance', requireFinanceAccess, (req: AuthedRequest, res) => {
  const orgId = req.authUser!.organizationId!;
  const b = req.body ?? {};
  const projectId = String(b.projectId ?? '');
  const type = String(b.type ?? '');
  const category = String(b.category ?? '').trim();
  const amount = Number(b.amount ?? 0);

  if (!projectId || !['INCOME', 'FUND_GRANT', 'EXPENDITURE'].includes(type) || !category || !(amount > 0)) {
    res.status(400).json({ error: 'Valid project, type, category, and positive amount are required' });
    return;
  }

  if (!db.prepare(`SELECT id FROM projects WHERE id = ? AND organization_id = ?`).get(projectId, orgId)) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const rawActivityId = b.activityId ? String(b.activityId).trim() : null;
  const validActivityId =
    rawActivityId &&
    db.prepare(`SELECT id FROM activities WHERE id = ? AND organization_id = ?`).get(rawActivityId, orgId)
      ? rawActivityId
      : null;

  const id = uid('fin');
  db.prepare(
    `INSERT INTO financial_transactions (id, organization_id, project_id, activity_id, type, category, amount, currency, transaction_date, voucher_number, vendor_or_donor, description, recorded_by_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, 'APPROVED')`
  ).run(
    id,
    orgId,
    projectId,
    validActivityId,
    type,
    category,
    amount,
    String(b.transactionDate || new Date().toISOString().slice(0, 10)),
    b.voucherNumber ? String(b.voucherNumber).trim() : null,
    b.vendorOrDonor ? String(b.vendorOrDonor).trim() : null,
    b.description ? String(b.description).trim() : null,
    req.authUser!.id
  );

  res.status(201).json({ id });
});

apiRouter.patch('/finance/:id', requireFinanceAccess, (req: AuthedRequest, res) => {
  const orgId = req.authUser!.organizationId!;
  const { id } = req.params;
  const status = String(req.body?.status ?? '');

  if (!['PENDING', 'VERIFIED', 'APPROVED', 'REJECTED'].includes(status)) {
    res.status(400).json({ error: 'Invalid transaction status' });
    return;
  }

  const existing = db
    .prepare(`SELECT id FROM financial_transactions WHERE id = ? AND organization_id = ?`)
    .get(id, orgId);
  if (!existing) {
    res.status(404).json({ error: 'Transaction not found' });
    return;
  }

  db.prepare(`UPDATE financial_transactions SET status = ? WHERE id = ? AND organization_id = ?`).run(
    status,
    id,
    orgId
  );

  db.prepare(
    `INSERT INTO audit_logs (id, organization_id, actor_id, action, entity_type, entity_id, details_json, created_at)
     VALUES (?, ?, ?, 'FINANCE_STATUS_UPDATED', 'FinancialTransaction', ?, ?, ?)`
  ).run(
    uid('aud'),
    orgId,
    req.authUser!.id,
    id,
    JSON.stringify({ status }),
    new Date().toISOString()
  );

  res.json({ id, status });
});

// ==========================================
// 9. DASHBOARD AGGREGATION (FILTERED + SCOPED)
// ==========================================

function computeFilteredDashboard(user: AuthUser, query: Record<string, string>) {
  const orgId = user.organizationId!;
  const scope = getUserScopeFilter(user);

  const startDate = query.startDate || '';
  const endDate = query.endDate || '';
  const projectId = query.projectId || 'ALL';
  const activityId = query.activityId || 'ALL';
  const districtId = query.districtId || 'ALL';
  const talukaId = query.talukaId || 'ALL';
  const villageId = query.villageId || 'ALL';

  const rawSubs = db
    .prepare(
      `SELECT s.*, p.name AS project_name, p.code AS project_code,
              a.name AS activity_name, a.category AS activity_category,
              v.name AS village_name, v.latitude, v.longitude, v.district_id, v.taluka_id,
              d.name AS district_name, t.name AS taluka_name
       FROM form_submissions s
       JOIN projects p ON p.id = s.project_id
       LEFT JOIN activities a ON a.id = s.activity_id
       LEFT JOIN villages v ON v.id = s.village_id
       LEFT JOIN districts d ON d.id = v.district_id
       LEFT JOIN talukas t ON t.id = v.taluka_id
       WHERE s.organization_id = ? AND s.status != 'REJECTED'`
    )
    .all(orgId) as Record<string, unknown>[];

  const filteredSubs = rawSubs
    .filter((r) => {
      if (!scope.unrestricted) {
        if (!scope.projectIds.includes(String(r.project_id))) return false;
        if (r.village_id && !scope.villageIds.includes(String(r.village_id))) return false;
      }
      if (projectId !== 'ALL' && String(r.project_id) !== projectId) return false;
      if (activityId !== 'ALL' && String(r.activity_id) !== activityId) return false;
      if (districtId !== 'ALL' && String(r.district_id) !== districtId) return false;
      if (talukaId !== 'ALL' && String(r.taluka_id) !== talukaId) return false;
      if (villageId !== 'ALL' && String(r.village_id) !== villageId) return false;
      const colDate = String(r.collected_at).slice(0, 10);
      if (startDate && colDate < startDate) return false;
      if (endDate && colDate > endDate) return false;
      return true;
    })
    .map((r) => ({
      id: String(r.id),
      formId: String(r.form_id),
      projectId: String(r.project_id),
      projectName: String(r.project_name),
      projectCode: String(r.project_code),
      activityId: r.activity_id ? String(r.activity_id) : null,
      activityCategory: r.activity_category ? String(r.activity_category) : 'ACTIVITY',
      villageId: r.village_id ? String(r.village_id) : null,
      villageName: r.village_name ? String(r.village_name) : 'Unassigned',
      latitude: r.latitude !== null ? Number(r.latitude) : null,
      longitude: r.longitude !== null ? Number(r.longitude) : null,
      status: String(r.status),
      beneficiaryCount: Number(r.beneficiary_count ?? 0),
      collectedAt: String(r.collected_at),
      dataJson: JSON.parse(String(r.data_json || '{}')) as Record<string, unknown>,
    }));

  const targets = (
    db
      .prepare(
        `SELECT t.*, p.name AS project_name, a.name AS activity_name
         FROM targets t
         JOIN projects p ON p.id = t.project_id
         LEFT JOIN activities a ON a.id = t.activity_id
         WHERE t.organization_id = ?`
      )
      .all(orgId) as Record<string, unknown>[]
  ).filter((t) => {
    if (!scope.unrestricted && !scope.projectIds.includes(String(t.project_id))) return false;
    if (projectId !== 'ALL' && String(t.project_id) !== projectId) return false;
    if (activityId !== 'ALL' && t.activity_id && String(t.activity_id) !== activityId) return false;
    return true;
  });

  const totalTargetBeneficiaries = targets.reduce(
    (sum, t) => sum + Number(t.target_beneficiaries ?? 0),
    0
  );
  const totalActualBeneficiaries = filteredSubs.reduce(
    (sum, s) => sum + s.beneficiaryCount,
    0
  );
  const approvedCount = filteredSubs.filter((s) => s.status === 'APPROVED').length;
  const pendingReviewCount = filteredSubs.filter((s) => s.status === 'SUBMITTED').length;

  const outputCount = filteredSubs.filter((s) => s.activityCategory === 'OUTPUT').length;
  const outcomeCount = filteredSubs.filter((s) => s.activityCategory === 'OUTCOME').length;
  const impactCount = filteredSubs.filter((s) => s.activityCategory === 'IMPACT').length;

  // Target Progress Breakdown
  const targetProgress = targets.map((t) => {
    const matching = filteredSubs.filter((s) => {
      if (String(s.projectId) !== String(t.project_id)) return false;
      if (t.activity_id && s.activityId !== String(t.activity_id)) return false;
      return true;
    });
    const actualBeneficiaries = matching.reduce((acc, m) => acc + m.beneficiaryCount, 0);
    const actualSubmissions = matching.length;
    const tQty = Number(t.target_quantity ?? 0);
    const tBen = Number(t.target_beneficiaries ?? 0);
    const actualQty = matching.reduce((acc, m) => {
      const val = Number(
        m.dataJson.households_connected ?? m.dataJson.shg_members_trained ?? 1
      );
      return acc + (Number.isFinite(val) ? val : 1);
    }, 0);

    return {
      id: String(t.id),
      title: String(t.title),
      projectName: String(t.project_name),
      level: String(t.level),
      unit: String(t.unit),
      targetQuantity: tQty,
      actualQuantity: actualQty,
      targetBeneficiaries: tBen,
      actualBeneficiaries,
      actualSubmissions,
      attainmentPct: computeTargetAttainment(actualQty, tQty),
    };
  });

  const avgPhysicalProgress =
    targetProgress.length > 0
      ? Math.round(
          targetProgress.reduce((sum, tp) => sum + Math.min(100, tp.attainmentPct), 0) /
            targetProgress.length
        )
      : computeTargetAttainment(totalActualBeneficiaries, totalTargetBeneficiaries);

  // Finance summary (ONLY for Finance roles!)
  let financeSummary: {
    totalBudget: number;
    totalGrants: number;
    totalExpenditure: number;
    utilizationPct: number;
  } | null = null;

  if (FINANCE_ROLES.includes(user.role)) {
    const projRows = db
      .prepare(`SELECT id, total_budget FROM projects WHERE organization_id = ?`)
      .all(orgId) as { id: string; total_budget: number }[];
    const scopedProj = projRows.filter(
      (p) => projectId === 'ALL' || p.id === projectId
    );
    const totalBudget = scopedProj.reduce((s, p) => s + Number(p.total_budget), 0);

    const finRows = (
      db
        .prepare(`SELECT project_id, type, amount FROM financial_transactions WHERE organization_id = ? AND status != 'REJECTED'`)
        .all(orgId) as { project_id: string; type: string; amount: number }[]
    ).filter((f) => projectId === 'ALL' || f.project_id === projectId);

    const totalGrants = finRows
      .filter((f) => f.type === 'INCOME' || f.type === 'FUND_GRANT')
      .reduce((s, f) => s + Number(f.amount), 0);
    const totalExpenditure = finRows
      .filter((f) => f.type === 'EXPENDITURE')
      .reduce((s, f) => s + Number(f.amount), 0);

    financeSummary = {
      totalBudget,
      totalGrants,
      totalExpenditure,
      utilizationPct: computeTargetAttainment(totalExpenditure, totalGrants || totalBudget),
    };
  }

  // Monthly Trend Series for Recharts
  const monthBuckets = new Map<string, { month: string; beneficiaries: number; submissions: number }>();
  filteredSubs.forEach((s) => {
    const month = s.collectedAt.slice(0, 7);
    const cur = monthBuckets.get(month) ?? { month, beneficiaries: 0, submissions: 0 };
    cur.beneficiaries += s.beneficiaryCount;
    cur.submissions += 1;
    monthBuckets.set(month, cur);
  });
  const monthlyTrend = Array.from(monthBuckets.values()).sort((a, b) =>
    a.month.localeCompare(b.month)
  );

  // Village Map & Bar Breakdown
  const villageBuckets = new Map<
    string,
    {
      villageId: string;
      name: string;
      latitude: number;
      longitude: number;
      submissions: number;
      beneficiaries: number;
    }
  >();

  filteredSubs.forEach((s) => {
    if (!s.villageId) return;
    const cur = villageBuckets.get(s.villageId) ?? {
      villageId: s.villageId,
      name: s.villageName,
      latitude: s.latitude ?? 18.45,
      longitude: s.longitude ?? 73.75,
      submissions: 0,
      beneficiaries: 0,
    };
    cur.submissions += 1;
    cur.beneficiaries += s.beneficiaryCount;
    villageBuckets.set(s.villageId, cur);
  });

  // Dynamic Linked Form Widgets
  const forms = hydrateForms(
    orgId,
    scope.unrestricted ? undefined : scope.projectIds
  );
  const linkedWidgets = forms.flatMap((f) =>
    f.widgets
      .filter((w) => projectId === 'ALL' || f.projectId === projectId)
      .map((w) => {
        const formSubs = filteredSubs.filter((s) => s.formId === f.id);
        const value = evaluateWidgetValue(
          formSubs,
          w.metricFieldKey,
          w.aggregation as 'SUM' | 'COUNT' | 'AVG' | 'MIN' | 'MAX'
        );
        const breakdown =
          w.widgetType === 'DONUT_CHART' || w.widgetType === 'BAR_CHART'
            ? groupWidgetValues(
                formSubs,
                w.metricFieldKey,
                w.groupByFieldKey,
                w.aggregation as 'SUM' | 'COUNT' | 'AVG' | 'MIN' | 'MAX'
              )
            : [];

        return {
          ...w,
          formTitle: f.title,
          value,
          breakdown,
        };
      })
  );

  return {
    unrestricted: scope.unrestricted,
    kpis: {
      totalSubmissions: filteredSubs.length,
      approvedSubmissions: approvedCount,
      pendingApprovals: pendingReviewCount,
      totalBeneficiaries: totalActualBeneficiaries,
      targetBeneficiaries: totalTargetBeneficiaries,
      physicalProgressPct: avgPhysicalProgress,
      indicatorsCount: targets.length,
      activitiesCount: new Set(filteredSubs.map((s) => s.activityId).filter(Boolean)).size,
      outputCount,
      outcomeCount,
      impactCount,
    },
    financeSummary,
    targetProgress,
    monthlyTrend,
    villageStats: Array.from(villageBuckets.values()),
    linkedWidgets,
  };
}

apiRouter.get('/dashboard', requireAuth, (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!user.organizationId) {
    res.status(400).json({ error: 'Tenant dashboard requires an NGO workspace' });
    return;
  }

  const query = Object.fromEntries(
    Object.entries(req.query).map(([k, v]) => [k, String(v ?? '')])
  );
  res.json(computeFilteredDashboard(user, query));
});

// ==========================================
// 10. AI-POWERED ANALYTICAL REPORTS (GEMINI)
// ==========================================

apiRouter.get('/reports', requireAuth, (req: AuthedRequest, res) => {
  const orgId = req.authUser!.organizationId;
  if (!orgId) {
    res.json({ reports: [] });
    return;
  }

  const rows = db
    .prepare(
      `SELECT r.*, u.full_name AS generated_by_name
       FROM analytical_reports r
       JOIN users u ON u.id = r.generated_by_id
       WHERE r.organization_id = ?
       ORDER BY r.created_at DESC`
    )
    .all(orgId) as Record<string, unknown>[];

  res.json({
    reports: rows.map((r) => ({
      id: String(r.id),
      organizationId: String(r.organization_id),
      generatedById: String(r.generated_by_id),
      generatedByName: String(r.generated_by_name),
      title: String(r.title),
      filtersJson: JSON.parse(String(r.filters_json || '{}')),
      metricsSnapshotJson: JSON.parse(String(r.metrics_snapshot_json || '{}')),
      aiInsightsMarkdown: String(r.ai_insights_markdown),
      createdAt: String(r.created_at),
    })),
  });
});

apiRouter.post('/reports/generate', requireAuth, async (req: AuthedRequest, res) => {
  const user = req.authUser!;
  if (!user.organizationId) {
    res.status(400).json({ error: 'Organization context required' });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    res.status(503).json({
      error:
        'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets to generate AI analytical reports.',
    });
    return;
  }

  const filters = (req.body?.filters ?? {}) as Record<string, string>;
  const title =
    String(req.body?.title ?? '').trim() ||
    `MIS Impact & Target Analysis (${new Date().toISOString().slice(0, 10)})`;

  const snapshot = computeFilteredDashboard(user, filters);
  const orgRow = db
    .prepare(`SELECT name, district, state FROM organizations WHERE id = ?`)
    .get(user.organizationId) as { name: string; district: string | null; state: string | null };

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const prompt = `You are a Principal Monitoring, Evaluation, Accountability & Learning (MEAL) Director preparing a comprehensive, donor-ready analytical report for "${orgRow.name}" (${orgRow.district ?? ''}, ${orgRow.state ?? ''}).

LIVE FILTERED MIS DATASET:
- Applied Filters: ${JSON.stringify(filters)}
- KPI Summary: ${JSON.stringify(snapshot.kpis)}
- Target Attainment Breakdown: ${JSON.stringify(snapshot.targetProgress)}
- Monthly Trend Series: ${JSON.stringify(snapshot.monthlyTrend)}
- Village Geographic Reach Breakdown: ${JSON.stringify(snapshot.villageStats)}
- Custom Linked Widgets Summary: ${JSON.stringify(snapshot.linkedWidgets.map((w) => ({ title: w.title, category: w.metricCategory, value: w.value, breakdown: w.breakdown })))}
${snapshot.financeSummary ? `- Financial Utilization Summary: ${JSON.stringify(snapshot.financeSummary)}` : ''}

Produce a thorough, multi-section executive report in clean GitHub-Flavored Markdown. You MUST include ALL 5 sections below with real numbers from the dataset above (never invent figures not supported by the data; if a table has no rows for the filter, clearly state that):

## 1. Executive Summary & Key Findings
Write a 4-5 sentence executive synthesis citing actual beneficiary counts, physical progress %, approval pipeline health, and geographic reach. Follow with 4 concise bullet points titled **Key Findings** highlighting the highest-impact quantitative takeaways.

## 2. Target Attainment & Indicator Performance Table
Provide a clean Markdown pipe table with columns:
| Indicator | Level | Actual | Target | Attainment % | Performance Status |
Include every item from the Target Attainment Breakdown (plus a short 2-3 sentence analytical commentary below the table comparing top-performing vs lagging indicators).

## 3. Auto-Generated Graph Descriptions & Trend Insights
Provide crisp, structured analytical narratives explaining each visual graph rendered from this filtered dataset:
- **Monthly Beneficiary Reach Chart Analysis:** Describe the month-over-month trajectory, peak activity month, growth or deceleration trends, and submission consistency.
- **Village Distribution & Concentration Analysis:** Explain how beneficiary reach is distributed across reporting villages, identifying top-performing hubs vs underserved villages.
- **Activity & Linked Form Widget Breakdown:** Interpret the intervention mix and custom form outputs/outcomes/impacts${snapshot.financeSummary ? ', plus Financial Burn Rate vs Physical Delivery alignment.' : '.'}

## 4. Geographic & Village Coverage Table
Provide a clean Markdown pipe table with columns:
| Village | Field Submissions | Beneficiaries Reached | Share of Total Reach (%) | Priority Focus |
Include every village from Village Geographic Reach Breakdown sorted by beneficiaries descending.

## 5. Deep Analytical Insights, Bottlenecks & Strategic Recommendations
Provide:
- **Emerging Trends & Operational Bottlenecks:** 3 bullet points examining approval backlog, data quality, geographic disparity, or target shortfalls.
- **Actionable Recommendations (Next 30–60 Days):** 5 concrete, prioritized recommendations for Field Staff, Reporting Officers, and Program Leadership.`;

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
          const text = response.text?.trim();
          if (text) {
            markdown = text;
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
      res.status(502).json({ error: 'AI service returned an empty response' });
      return;
    }

    const reportId = uid('rep');
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO analytical_reports (id, organization_id, generated_by_id, title, filters_json, metrics_snapshot_json, ai_insights_markdown, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      reportId,
      user.organizationId,
      user.id,
      title,
      JSON.stringify(filters),
      JSON.stringify(snapshot),
      markdown,
      now
    );

    res.status(201).json({
      report: {
        id: reportId,
        organizationId: user.organizationId,
        generatedById: user.id,
        generatedByName: user.fullName,
        title,
        filtersJson: filters,
        metricsSnapshotJson: snapshot,
        aiInsightsMarkdown: markdown,
        createdAt: now,
      },
    });
  } catch (err) {
    console.error('Gemini report generation error:', err);
    const rawMsg = err instanceof Error ? err.message : 'Failed to generate AI report';
    const errName = err instanceof Error ? err.name : '';
    let friendlyMsg = 'AI report generation failed. Please retry in a few seconds.';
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

// Register Module 1–4 Dynamic Schema, Grants, Auto-Analytics & Reports Hub routes
registerDynamicModuleRoutes(apiRouter, {
  requireAuth,
  requireRole,
  requireFinanceAccess,
});

// Guarantee unmatched /api/* routes return JSON 404 rather than falling through to SPA HTML
apiRouter.use((_req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

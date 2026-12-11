import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { FINANCE_ROLES, type AuthUser, type SystemRole } from '../src/types/mis.ts';

// 365-day rolling session lifetime; slides forward continuously so active users never expire
export const TOKEN_TTL_MS = 365 * 24 * 60 * 60 * 1000;
export const TOKEN_TTL_SECONDS = Math.floor(TOKEN_TTL_MS / 1000);
// Refresh session expiry & cookie every 15 minutes of elapsed lifetime
const SLIDING_RENEW_INTERVAL_MS = 15 * 60 * 1000;
export const SESSION_COOKIE_NAME = 'impactmis_sid';

// Ephemeral fallback key when SESSION_SECRET env var is not configured
const FALLBACK_SIGNING_SECRET = crypto.randomBytes(32);

function getSigningSecret(): Buffer {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  return FALLBACK_SIGNING_SECRET;
}

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(plain: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(plain, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export interface TokenPayload {
  userId: string;
  role: SystemRole;
  organizationId: string | null;
  exp: number;
}

export interface SessionStore {
  saveSession(tokenHash: string, payload: TokenPayload): void;
  findSession(tokenHash: string): TokenPayload | null;
  touchSession?(tokenHash: string, newExp: number): void;
  deleteSession(tokenHash: string): void;
  revokeHash?(tokenHash: string, expiresAt: number): void;
  isRevoked?(tokenHash: string): boolean;
  pruneExpiredSessions(nowMs: number): void;
}

// Fallback in-memory store (used only in standalone unit tests before SQLite store registers)
const memorySessions = new Map<string, TokenPayload>();
const memoryRevoked = new Map<string, number>();
let activeStore: SessionStore = {
  saveSession(tokenHash, payload) {
    memorySessions.set(tokenHash, payload);
  },
  findSession(tokenHash) {
    const found = memorySessions.get(tokenHash);
    if (!found || found.exp < Date.now()) {
      memorySessions.delete(tokenHash);
      return null;
    }
    return found;
  },
  touchSession(tokenHash, newExp) {
    const found = memorySessions.get(tokenHash);
    if (found) {
      found.exp = newExp;
      memorySessions.set(tokenHash, found);
    }
  },
  deleteSession(tokenHash) {
    memorySessions.delete(tokenHash);
  },
  revokeHash(tokenHash, expiresAt) {
    memoryRevoked.set(tokenHash, expiresAt);
  },
  isRevoked(tokenHash) {
    const exp = memoryRevoked.get(tokenHash);
    if (!exp) return false;
    if (exp <= Date.now()) {
      memoryRevoked.delete(tokenHash);
      return false;
    }
    return true;
  },
  pruneExpiredSessions(nowMs) {
    for (const [k, v] of memorySessions.entries()) {
      if (v.exp <= nowMs) memorySessions.delete(k);
    }
    for (const [k, exp] of memoryRevoked.entries()) {
      if (exp <= nowMs) memoryRevoked.delete(k);
    }
  },
};

export function registerSessionStore(store: SessionStore): void {
  activeStore = store;
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function signPayloadSegment(payloadB64: string): string {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(payloadB64)
    .digest('base64url');
}

function verifySignedTokenPayload(token: string): TokenPayload | null {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = signPayloadSegment(payloadB64);
  const actualBuf = Buffer.from(sigB64);
  const expectedBuf = Buffer.from(expectedSig);
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      u?: unknown;
      r?: unknown;
      o?: unknown;
      e?: unknown;
    };
    if (
      typeof parsed.u !== 'string' ||
      !parsed.u ||
      typeof parsed.r !== 'string' ||
      typeof parsed.e !== 'number' ||
      parsed.e < Date.now()
    ) {
      return null;
    }
    return {
      userId: parsed.u,
      role: parsed.r as SystemRole,
      organizationId: typeof parsed.o === 'string' && parsed.o ? parsed.o : null,
      exp: parsed.e,
    };
  } catch {
    return null;
  }
}

export function signSessionToken(user: AuthUser): string {
  const now = Date.now();
  activeStore.pruneExpiredSessions(now);
  const exp = now + TOKEN_TTL_MS;
  const payload: TokenPayload = {
    userId: user.id,
    role: user.role,
    organizationId: user.organizationId,
    exp,
  };
  const payloadB64 = Buffer.from(
    JSON.stringify({
      u: user.id,
      r: user.role,
      o: user.organizationId,
      e: exp,
      n: crypto.randomBytes(12).toString('base64url'),
    }),
    'utf8'
  ).toString('base64url');
  const sigB64 = signPayloadSegment(payloadB64);
  const token = `${payloadB64}.${sigB64}`;
  activeStore.saveSession(hashSessionToken(token), payload);
  return token;
}

export function verifySessionToken(token: string): TokenPayload | null {
  if (!token || token.length < 20) return null;
  const tokenHash = hashSessionToken(token);
  if (activeStore.isRevoked?.(tokenHash)) {
    return null;
  }

  const stored = activeStore.findSession(tokenHash);
  if (stored && stored.userId && stored.exp && stored.exp >= Date.now()) {
    return stored;
  }

  // Fallback for stateless HMAC-signed tokens (survives container restarts when SESSION_SECRET is set)
  const signedPayload = verifySignedTokenPayload(token);
  if (!signedPayload) return null;

  // Re-hydrate into active session store for sliding expiry tracking
  activeStore.saveSession(tokenHash, signedPayload);
  return signedPayload;
}

export function touchSessionToken(
  req: Request,
  res: Response,
  token: string,
  payload: TokenPayload,
  options: { viaCookie?: boolean; force?: boolean } = {}
): void {
  const now = Date.now();
  const shouldRenew =
    options.force === true || payload.exp - now < TOKEN_TTL_MS - SLIDING_RENEW_INTERVAL_MS;
  if (!shouldRenew) return;

  const newExp = now + TOKEN_TTL_MS;
  const tokenHash = hashSessionToken(token);
  if (activeStore.touchSession) {
    activeStore.touchSession(tokenHash, newExp);
  } else {
    activeStore.saveSession(tokenHash, { ...payload, exp: newExp });
  }
  payload.exp = newExp;

  if (options.viaCookie) {
    setSessionCookie(req, res, token);
  }
}

/**
 * Slides an active session forward AND rotates to a freshly signed 365-day token
 * so both the DB expiry and embedded HMAC payload expiry continuously reset.
 * Keeps the previous token valid in the session store for concurrent in-flight
 * requests to prevent race-condition 401s (explicit logout revokes immediately).
 */
export function renewSessionToken(
  req: Request,
  res: Response,
  user: AuthUser,
  currentToken: string,
  currentPayload: TokenPayload,
  options: { viaCookie?: boolean; forceRotate?: boolean } = {}
): string {
  const now = Date.now();
  const ageMs = TOKEN_TTL_MS - (currentPayload.exp - now);
  const shouldRotate = options.forceRotate === true || ageMs >= 24 * 60 * 60 * 1000;

  if (!shouldRotate) {
    touchSessionToken(req, res, currentToken, currentPayload, {
      viaCookie: options.viaCookie,
      force: true,
    });
    return currentToken;
  }

  // Keep previous token alive briefly in DB for in-flight parallel requests, then issue fresh 365-day token
  touchSessionToken(req, res, currentToken, currentPayload, { viaCookie: false, force: false });
  const freshToken = signSessionToken(user);
  if (options.viaCookie !== false) {
    setSessionCookie(req, res, freshToken);
  }
  return freshToken;
}

export function revokeSessionToken(token: string | null | undefined): void {
  if (!token) return;
  const tokenHash = hashSessionToken(token);
  activeStore.deleteSession(tokenHash);
  activeStore.revokeHash?.(tokenHash, Date.now() + TOKEN_TTL_MS);
}

function isHttpsRequest(req: Request): boolean {
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
  return req.secure || forwardedProto === 'https';
}

export function parseSessionCookie(req: Request): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === SESSION_COOKIE_NAME) {
      const val = part.slice(idx + 1).trim();
      return val ? decodeURIComponent(val) : null;
    }
  }
  return null;
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const secure = isHttpsRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${TOKEN_TTL_SECONDS}`,
    'HttpOnly',
    ...(secure ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    ...(secure ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function passesCsrfCheck(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  // Custom header set by fetch wrapper blocks cross-site HTML form submissions
  if (String(req.headers['x-requested-with'] ?? '').toLowerCase() === 'xmlhttprequest') {
    return true;
  }
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
  if (origin && host) {
    try {
      const parsedOrigin = new URL(origin);
      return parsedOrigin.host === host;
    } catch {
      return false;
    }
  }
  return false;
}

export interface AuthedRequest extends Request {
  authUser?: AuthUser;
  authToken?: string;
  authPayload?: TokenPayload;
  authViaCookie?: boolean;
}

export type LoadUserFn = (userId: string) => AuthUser | null;

export function createAuthMiddlewares(loadUser: LoadUserFn) {
  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    const cookieToken = parseSessionCookie(req);
    let token: string | null = null;
    let viaCookie = false;

    if (header && header.startsWith('Bearer ')) {
      token = header.slice('Bearer '.length).trim();
    } else if (cookieToken) {
      token = cookieToken;
      viaCookie = true;
    }

    if (!token) {
      res.status(401).json({ error: 'Unauthorized: Missing session token' });
      return;
    }

    if (viaCookie && !passesCsrfCheck(req)) {
      res.status(403).json({ error: 'Forbidden: Cross-site request check failed' });
      return;
    }

    let payload = verifySessionToken(token);
    // If an in-memory Bearer token became stale but a valid HttpOnly cookie exists, fall back cleanly
    if (!payload && !viaCookie && cookieToken && cookieToken !== token) {
      if (passesCsrfCheck(req)) {
        const cookiePayload = verifySessionToken(cookieToken);
        if (cookiePayload) {
          token = cookieToken;
          viaCookie = true;
          payload = cookiePayload;
        }
      }
    }

    if (!payload) {
      res.status(401).json({ error: 'Unauthorized: Invalid or expired session' });
      return;
    }

    const user = loadUser(payload.userId);
    if (!user) {
      res.status(401).json({ error: 'Unauthorized: Account inactive or missing' });
      return;
    }

    // Automatically slide active sessions forward so active users never get logged out
    touchSessionToken(req, res, token, payload, { viaCookie });

    req.authUser = user;
    req.authToken = token;
    req.authPayload = payload;
    req.authViaCookie = viaCookie;
    next();
  };

  const requireRole = (roles: SystemRole[]) => {
    return (req: AuthedRequest, res: Response, next: NextFunction) => {
      requireAuth(req, res, () => {
        if (!req.authUser || !roles.includes(req.authUser.role)) {
          res.status(403).json({ error: 'Forbidden: Insufficient role permissions' });
          return;
        }
        next();
      });
    };
  };

  const requireFinanceAccess = requireRole(FINANCE_ROLES);

  return { requireAuth, requireRole, requireFinanceAccess };
}

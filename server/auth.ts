import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { FINANCE_ROLES, type AuthUser, type SystemRole } from '../src/types/mis';

const SESSION_SECRET =
  process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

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

interface TokenPayload {
  userId: string;
  role: SystemRole;
  organizationId: string | null;
  exp: number;
}

export function signSessionToken(user: AuthUser): string {
  const payload: TokenPayload = {
    userId: user.id,
    role: user.role,
    organizationId: user.organizationId,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as TokenPayload;
    if (!parsed.userId || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export interface AuthedRequest extends Request {
  authUser?: AuthUser;
}

export type LoadUserFn = (userId: string) => AuthUser | null;

export function createAuthMiddlewares(loadUser: LoadUserFn) {
  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Unauthorized: Missing Bearer token' });
      return;
    }
    const token = header.slice('Bearer '.length).trim();
    const payload = verifySessionToken(token);
    if (!payload) {
      res.status(401).json({ error: 'Unauthorized: Invalid or expired session' });
      return;
    }

    const user = loadUser(payload.userId);
    if (!user) {
      res.status(401).json({ error: 'Unauthorized: Account inactive or missing' });
      return;
    }
    req.authUser = user;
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

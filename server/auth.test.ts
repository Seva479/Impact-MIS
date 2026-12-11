import test from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import {
  clearSessionCookie,
  createAuthMiddlewares,
  parseSessionCookie,
  registerSessionStore,
  renewSessionToken,
  revokeSessionToken,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  signSessionToken,
  TOKEN_TTL_MS,
  TOKEN_TTL_SECONDS,
  touchSessionToken,
  verifySessionToken,
  type TokenPayload,
} from './auth';
import type { AuthUser } from '../src/types/mis';

const mockUser: AuthUser = {
  id: 'usr_test_1',
  email: 'admin@test.org',
  fullName: 'Test Admin',
  phone: null,
  role: 'NGO_ADMIN',
  designation: 'Admin',
  organizationId: 'org_test_1',
  organizationName: 'Test NGO',
  organizationSlug: 'test-ngo',
  organizationLogoUrl: null,
  organizationPhotoUrl: null,
  isReportingOfficer: true,
  reportingToId: null,
};

function setupMockStore() {
  const persisted = new Map<string, TokenPayload>();
  const revoked = new Map<string, number>();
  registerSessionStore({
    saveSession: (hash, payload) => persisted.set(hash, payload),
    findSession: (hash) => persisted.get(hash) ?? null,
    touchSession: (hash, newExp) => {
      const existing = persisted.get(hash);
      if (existing) persisted.set(hash, { ...existing, exp: newExp });
    },
    deleteSession: (hash) => {
      persisted.delete(hash);
    },
    revokeHash: (hash, exp) => {
      revoked.set(hash, exp);
    },
    isRevoked: (hash) => {
      const exp = revoked.get(hash);
      return Boolean(exp && exp > Date.now());
    },
    pruneExpiredSessions: (nowMs) => {
      for (const [k, v] of persisted.entries()) {
        if (v.exp <= nowMs) persisted.delete(k);
      }
      for (const [k, exp] of revoked.entries()) {
        if (exp <= nowMs) revoked.delete(k);
      }
    },
  });
  return { persisted, revoked };
}

test('persistent session store issues 365-day signed tokens that survive store reset and revoke cleanly', () => {
  const { persisted } = setupMockStore();

  const token = signSessionToken(mockUser);
  assert.ok(token.length >= 32);
  // Raw token must NOT be stored as key — only its SHA-256 hash
  assert.equal(persisted.has(token), false);
  assert.equal(persisted.size, 1);

  const verified = verifySessionToken(token);
  assert.equal(verified?.userId, mockUser.id);
  assert.equal(verified?.organizationId, mockUser.organizationId);
  assert.ok(verified && verified.exp - Date.now() > 364 * 24 * 60 * 60 * 1000);

  // Even if volatile session table resets (e.g. Cloud Run restart), HMAC-signed token re-hydrates
  persisted.clear();
  const rehydrated = verifySessionToken(token);
  assert.equal(rehydrated?.userId, mockUser.id);
  assert.equal(persisted.size, 1);

  // Explicit logout revokes even a validly signed token immediately
  revokeSessionToken(token);
  assert.equal(verifySessionToken(token), null);
});

test('touchSessionToken and renewSessionToken roll 365-day expiry forward without dropping concurrent requests', () => {
  const { persisted } = setupMockStore();
  const token = signSessionToken(mockUser);
  const payload = verifySessionToken(token)!;
  // Simulate an older session with only 10 days remaining
  payload.exp = Date.now() + 10 * 24 * 60 * 60 * 1000;

  const headers: Record<string, string> = {};
  const res = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
  } as unknown as Response;

  touchSessionToken(
    { secure: false, headers: { 'x-forwarded-proto': 'https' } } as unknown as Request,
    res,
    token,
    payload,
    { viaCookie: true }
  );

  assert.ok(payload.exp >= Date.now() + TOKEN_TTL_MS - 5000);
  const stored = Array.from(persisted.values())[0];
  assert.ok(stored.exp >= Date.now() + TOKEN_TTL_MS - 5000);
  assert.match(headers['set-cookie'], /HttpOnly/);
  assert.match(headers['set-cookie'], new RegExp(`Max-Age=${TOKEN_TTL_SECONDS}`));

  // Force-rotate emits a brand new signed 365-day token while keeping previous token valid for in-flight calls
  const rotated = renewSessionToken(
    { secure: false, headers: { 'x-forwarded-proto': 'https' } } as unknown as Request,
    res,
    mockUser,
    token,
    payload,
    { viaCookie: true, forceRotate: true }
  );
  assert.notEqual(rotated, token);
  assert.equal(verifySessionToken(rotated)?.userId, mockUser.id);
  assert.equal(verifySessionToken(token)?.userId, mockUser.id);
  assert.match(headers['set-cookie'], new RegExp(`Max-Age=${TOKEN_TTL_SECONDS}`));
});

test('setSessionCookie emits Secure SameSite=None Partitioned on HTTPS and SameSite=Lax on localhost HTTP', () => {
  const headers: Record<string, string> = {};
  const res = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
  } as unknown as Response;

  setSessionCookie(
    { secure: false, headers: { 'x-forwarded-proto': 'https' } } as unknown as Request,
    res,
    'tok_abc123'
  );
  assert.match(headers['set-cookie'], /HttpOnly/);
  assert.match(headers['set-cookie'], /Secure/);
  assert.match(headers['set-cookie'], /SameSite=None/);
  assert.match(headers['set-cookie'], /Partitioned/);

  setSessionCookie(
    { secure: false, headers: {} } as unknown as Request,
    res,
    'tok_abc123'
  );
  assert.match(headers['set-cookie'], /HttpOnly/);
  assert.match(headers['set-cookie'], /SameSite=Lax/);
  assert.doesNotMatch(headers['set-cookie'], /SameSite=None/);

  clearSessionCookie(
    { secure: false, headers: { 'x-forwarded-proto': 'https' } } as unknown as Request,
    res
  );
  assert.match(headers['set-cookie'], /Max-Age=0/);
});

test('requireAuth enforces CSRF check on cookie-authenticated mutations and falls back cleanly from stale Bearer to valid cookie', () => {
  setupMockStore();
  const token = signSessionToken(mockUser);
  const { requireAuth } = createAuthMiddlewares((id) => (id === mockUser.id ? mockUser : null));

  let statusCode = 200;
  let nextCalled = false;
  const makeRes = () =>
    ({
      setHeader() {},
      status(code: number) {
        statusCode = code;
        return this;
      },
      json() {
        return this;
      },
    }) as unknown as Response;

  // Cookie-authenticated POST without X-Requested-With or Origin should be rejected (403)
  statusCode = 200;
  nextCalled = false;
  requireAuth(
    {
      method: 'POST',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
    } as unknown as Request,
    makeRes(),
    () => {
      nextCalled = true;
    }
  );
  assert.equal(statusCode, 403);
  assert.equal(nextCalled, false);

  // Cookie-authenticated POST with X-Requested-With passes
  statusCode = 200;
  nextCalled = false;
  requireAuth(
    {
      method: 'POST',
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
        'x-requested-with': 'XMLHttpRequest',
      },
    } as unknown as Request,
    makeRes(),
    () => {
      nextCalled = true;
    }
  );
  assert.equal(statusCode, 200);
  assert.equal(nextCalled, true);

  // Stale Bearer token + valid HttpOnly cookie falls back cleanly without 401
  statusCode = 200;
  nextCalled = false;
  requireAuth(
    {
      method: 'GET',
      headers: {
        authorization: 'Bearer stale_invalid_token_1234567890',
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
        'x-requested-with': 'XMLHttpRequest',
      },
    } as unknown as Request,
    makeRes(),
    () => {
      nextCalled = true;
    }
  );
  assert.equal(statusCode, 200);
  assert.equal(nextCalled, true);

  assert.equal(
    parseSessionCookie({ headers: { cookie: `foo=bar; ${SESSION_COOKIE_NAME}=${token}` } } as unknown as Request),
    token
  );
});

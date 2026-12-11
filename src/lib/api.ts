import {
  getActiveDataOwnerId,
  loadPersistentRecord,
  savePersistentRecord,
} from './persistentDataStore';

const LEGACY_TOKEN_STORAGE_KEY = 'impactmis_auth_token';

// Clear any legacy localStorage token left from earlier sessions
try {
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(LEGACY_TOKEN_STORAGE_KEY);
  }
} catch {
  // ignore storage errors
}

// Keep Bearer token strictly in JS memory; persistent browser sessions use HttpOnly cookies
let authToken: string | null = null;
let unauthorizedHandler: ((reason?: string) => void) | null = null;
let sessionRecoveryHandler: (() => Promise<string | null>) | null = null;
let inFlightRecovery: Promise<string | null> | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function registerUnauthorizedHandler(handler: ((reason?: string) => void) | null) {
  unauthorizedHandler = handler;
}

export function registerSessionRecoveryHandler(handler: (() => Promise<string | null>) | null) {
  sessionRecoveryHandler = handler;
}

function isCacheableGetUrl(url: string): boolean {
  return (
    url.startsWith('/api/') &&
    !url.startsWith('/api/auth/') &&
    !url.startsWith('/api/cloud-backup/')
  );
}

async function attemptSessionRecovery(): Promise<string | null> {
  if (!sessionRecoveryHandler) return null;
  if (!inFlightRecovery) {
    inFlightRecovery = Promise.resolve()
      .then(() => sessionRecoveryHandler!())
      .catch(() => null)
      .finally(() => {
        inFlightRecovery = null;
      });
  }
  return inFlightRecovery;
}

async function performFetch(
  url: string,
  options: RequestInit,
  tokenOverride?: string | null
): Promise<Response> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'XMLHttpRequest');
  }
  const effectiveToken = tokenOverride !== undefined ? tokenOverride : authToken;
  if (effectiveToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${effectiveToken}`);
  } else if (tokenOverride !== undefined && effectiveToken) {
    headers.set('Authorization', `Bearer ${effectiveToken}`);
  }

  return fetch(url, {
    ...options,
    headers,
    credentials: 'same-origin',
  });
}

export async function apiFetch<T = unknown>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const method = String(options.method ?? 'GET').toUpperCase();
  const canCacheGet = method === 'GET' && isCacheableGetUrl(url);
  const cacheKey = `api:${url}`;

  let res: Response;
  try {
    res = await performFetch(url, options);
  } catch (networkErr) {
    // Offline/network fallback: serve last persisted record from IndexedDB if available
    if (canCacheGet && typeof window !== 'undefined') {
      const cached = await loadPersistentRecord<T>(getActiveDataOwnerId(), cacheKey);
      if (cached) {
        return cached.value;
      }
    }
    throw networkErr;
  }

  const isAuthAttempt =
    url.startsWith('/api/auth/login') ||
    url.startsWith('/api/auth/google-super-admin') ||
    url.startsWith('/api/auth/firebase-super-admin-refresh') ||
    url.startsWith('/api/auth/firebase-session-refresh') ||
    url.startsWith('/api/auth/session') ||
    url.startsWith('/api/auth/me');

  // Silently attempt to recover/renew the session once before showing Session Expired
  if (res.status === 401 && !isAuthAttempt && sessionRecoveryHandler) {
    const recoveredToken = await attemptSessionRecovery();
    if (recoveredToken) {
      res = await performFetch(url, options, recoveredToken);
    }
  }

  const contentType = res.headers.get('content-type') || '';

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    if (contentType.includes('application/json')) {
      const errBody = await res.json().catch(() => null);
      if (errBody?.error) message = String(errBody.error);
    } else if (res.status === 502 || res.status === 503 || res.status === 504) {
      message = 'The server took too long to respond or is temporarily busy. Please retry in a moment.';
    }

    if (res.status === 401 && !isAuthAttempt) {
      // Clear ONLY the in-memory auth token — NEVER clear IndexedDB or local user data
      authToken = null;
      unauthorizedHandler?.(message);

      // Hydrate Read-Only view from IndexedDB for GET requests so data stays visible!
      if (canCacheGet && typeof window !== 'undefined') {
        const cached = await loadPersistentRecord<T>(getActiveDataOwnerId(), cacheKey);
        if (cached) {
          return cached.value;
        }
      }
      if (method !== 'GET') {
        throw new Error('Session expired. Please re-login to edit. Your data is safe.');
      }
    }

    throw new Error(message);
  }

  if (
    typeof window !== 'undefined' &&
    (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') &&
    !url.startsWith('/api/auth/') &&
    !url.startsWith('/api/cloud-backup/')
  ) {
    window.dispatchEvent(new Event('impactmis:data-mutated'));
  }

  if (contentType.includes('application/json')) {
    const json = (await res.json()) as T;
    if (canCacheGet && typeof window !== 'undefined') {
      void savePersistentRecord(getActiveDataOwnerId(), cacheKey, json).catch(() => {
        // Non-blocking IndexedDB write
      });
    }
    return json;
  }
  if (contentType.includes('text/html')) {
    throw new Error('Server returned an unexpected HTML response. Please refresh the page and retry.');
  }
  return (await res.blob()) as unknown as T;
}

export async function fileToBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

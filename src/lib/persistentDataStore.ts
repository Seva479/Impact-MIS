import type { AuthUser } from '../types/mis';

/**
 * Decoupled Client-Side Persistent Data Vault (IndexedDB + localStorage).
 *
 * CRITICAL INVARIANTS:
 * 1. User data is keyed by ownerId (userId or organizationId) and stored independently of auth tokens.
 * 2. Session expiry or Logout MUST NEVER call deletePersistentRecordExplicitly or clearAllUserDataExplicitly.
 * 3. Data is ONLY removed when a user explicitly clicks a Delete action.
 */

export const PERSISTENT_DB_NAME = 'ImpactMIS_PersistentVault';
export const PERSISTENT_DB_VERSION = 1;
export const PERSISTENT_STORE_NAME = 'records';
export const LAST_PROFILE_META_KEY = 'impactmis_last_profile_meta_v1';
export const ACTIVE_OWNER_KEY = 'impactmis_active_data_owner_v1';

export interface PersistentEnvelope<T = unknown> {
  storageKey: string;
  ownerId: string;
  key: string;
  value: T;
  updatedAt: string;
}

export interface LastProfileMeta {
  user: AuthUser;
  lastRoute: string;
  savedAt: string;
}

export interface PersistentStorageDriver {
  get<T>(storageKey: string): Promise<PersistentEnvelope<T> | null>;
  put<T>(envelope: PersistentEnvelope<T>): Promise<void>;
  delete(storageKey: string): Promise<void>;
  getAllByOwner(ownerId: string): Promise<PersistentEnvelope<unknown>[]>;
  deleteAllByOwner(ownerId: string): Promise<number>;
}

export function buildScopedStorageKey(ownerId: string, key: string): string {
  const cleanOwner = String(ownerId || 'anonymous').trim();
  const cleanKey = String(key || 'default').trim();
  return `${cleanOwner}::${cleanKey}`;
}

export function getActiveDataOwnerId(user?: AuthUser | null): string {
  if (user) {
    return user.organizationId ? `org:${user.organizationId}` : `usr:${user.id}`;
  }
  try {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem(ACTIVE_OWNER_KEY);
      if (saved && saved.trim()) return saved.trim();
    }
  } catch {
    // ignore storage errors
  }
  return 'default';
}

export function setActiveDataOwnerId(user: AuthUser): string {
  const ownerId = getActiveDataOwnerId(user);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(ACTIVE_OWNER_KEY, ownerId);
    }
  } catch {
    // ignore storage errors
  }
  return ownerId;
}

/**
 * Persists ONLY non-secret profile display metadata so the app can hydrate a Read-Only view
 * with the "Session expired. Please re-login to edit. Your data is safe." banner after reload.
 * NEVER stores passwords or auth tokens.
 */
export function saveLastProfileMeta(user: AuthUser, lastRoute: string): void {
  const safeUser: AuthUser = {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    phone: user.phone ?? null,
    role: user.role,
    designation: user.designation ?? null,
    organizationId: user.organizationId ?? null,
    organizationName: user.organizationName ?? null,
    organizationSlug: user.organizationSlug ?? null,
    organizationLogoUrl: user.organizationLogoUrl ?? null,
    organizationPhotoUrl: user.organizationPhotoUrl ?? null,
    isReportingOfficer: Boolean(user.isReportingOfficer),
    reportingToId: user.reportingToId ?? null,
  };
  const payload: LastProfileMeta = {
    user: safeUser,
    lastRoute,
    savedAt: new Date().toISOString(),
  };
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LAST_PROFILE_META_KEY, JSON.stringify(payload));
      setActiveDataOwnerId(safeUser);
    }
  } catch {
    // ignore quota errors
  }
}

export function loadLastProfileMeta(): LastProfileMeta | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(LAST_PROFILE_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LastProfileMeta;
    if (!parsed?.user?.id || !parsed?.user?.email) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Removes only the last-known profile pointer (used when user explicitly clicks "Switch Account"
 * or explicitly signs out — NEVER deletes the underlying IndexedDB records!).
 */
export function clearLastProfileMetaOnly(): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(LAST_PROFILE_META_KEY);
    }
  } catch {
    // ignore
  }
}

/**
 * Creates a pure in-memory driver (used in unit tests or non-browser environments).
 */
export function createMemoryStorageDriver(): PersistentStorageDriver {
  const map = new Map<string, PersistentEnvelope<unknown>>();
  return {
    async get<T>(storageKey: string): Promise<PersistentEnvelope<T> | null> {
      const found = map.get(storageKey);
      return found ? (found as PersistentEnvelope<T>) : null;
    },
    async put<T>(envelope: PersistentEnvelope<T>): Promise<void> {
      map.set(envelope.storageKey, envelope);
    },
    async delete(storageKey: string): Promise<void> {
      map.delete(storageKey);
    },
    async getAllByOwner(ownerId: string): Promise<PersistentEnvelope<unknown>[]> {
      const out: PersistentEnvelope<unknown>[] = [];
      for (const item of map.values()) {
        if (item.ownerId === ownerId) out.push(item);
      }
      return out;
    },
    async deleteAllByOwner(ownerId: string): Promise<number> {
      let deleted = 0;
      for (const [k, item] of map.entries()) {
        if (item.ownerId === ownerId) {
          map.delete(k);
          deleted++;
        }
      }
      return deleted;
    },
  };
}

let idbPromise: Promise<IDBDatabase> | null = null;

function openIndexedDb(): Promise<IDBDatabase> {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(PERSISTENT_DB_NAME, PERSISTENT_DB_VERSION);
    req.onupgradeneeded = () => {
      const database = req.result;
      if (!database.objectStoreNames.contains(PERSISTENT_STORE_NAME)) {
        const store = database.createObjectStore(PERSISTENT_STORE_NAME, {
          keyPath: 'storageKey',
        });
        store.createIndex('byOwner', 'ownerId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      idbPromise = null;
      reject(req.error ?? new Error('Failed to open IndexedDB'));
    };
  });
  return idbPromise;
}

function createIndexedDbDriver(): PersistentStorageDriver {
  return {
    async get<T>(storageKey: string): Promise<PersistentEnvelope<T> | null> {
      const db = await openIndexedDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(PERSISTENT_STORE_NAME, 'readonly');
        const req = tx.objectStore(PERSISTENT_STORE_NAME).get(storageKey);
        req.onsuccess = () => resolve((req.result as PersistentEnvelope<T>) ?? null);
        req.onerror = () => reject(req.error);
      });
    },
    async put<T>(envelope: PersistentEnvelope<T>): Promise<void> {
      const db = await openIndexedDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(PERSISTENT_STORE_NAME, 'readwrite');
        tx.objectStore(PERSISTENT_STORE_NAME).put(envelope);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
    async delete(storageKey: string): Promise<void> {
      const db = await openIndexedDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(PERSISTENT_STORE_NAME, 'readwrite');
        tx.objectStore(PERSISTENT_STORE_NAME).delete(storageKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
    async getAllByOwner(ownerId: string): Promise<PersistentEnvelope<unknown>[]> {
      const db = await openIndexedDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(PERSISTENT_STORE_NAME, 'readonly');
        const index = tx.objectStore(PERSISTENT_STORE_NAME).index('byOwner');
        const req = index.getAll(IDBKeyRange.only(ownerId));
        req.onsuccess = () => resolve((req.result as PersistentEnvelope<unknown>[]) ?? []);
        req.onerror = () => reject(req.error);
      });
    },
    async deleteAllByOwner(ownerId: string): Promise<number> {
      const db = await openIndexedDb();
      const items = await this.getAllByOwner(ownerId);
      if (items.length === 0) return 0;
      return new Promise((resolve, reject) => {
        const tx = db.transaction(PERSISTENT_STORE_NAME, 'readwrite');
        const store = tx.objectStore(PERSISTENT_STORE_NAME);
        for (const item of items) {
          store.delete(item.storageKey);
        }
        tx.oncomplete = () => resolve(items.length);
        tx.onerror = () => reject(tx.error);
      });
    },
  };
}

let activeDriver: PersistentStorageDriver =
  typeof indexedDB !== 'undefined' ? createIndexedDbDriver() : createMemoryStorageDriver();

export function setPersistentStorageDriverForTests(driver: PersistentStorageDriver): void {
  activeDriver = driver;
}

export async function savePersistentRecord<T>(
  ownerId: string,
  key: string,
  value: T
): Promise<PersistentEnvelope<T>> {
  const envelope: PersistentEnvelope<T> = {
    storageKey: buildScopedStorageKey(ownerId, key),
    ownerId,
    key,
    value,
    updatedAt: new Date().toISOString(),
  };
  await activeDriver.put(envelope);
  return envelope;
}

export async function loadPersistentRecord<T>(
  ownerId: string,
  key: string
): Promise<PersistentEnvelope<T> | null> {
  try {
    return await activeDriver.get<T>(buildScopedStorageKey(ownerId, key));
  } catch {
    return null;
  }
}

export async function listPersistentRecordsForOwner(
  ownerId: string
): Promise<PersistentEnvelope<unknown>[]> {
  try {
    return await activeDriver.getAllByOwner(ownerId);
  } catch {
    return [];
  }
}

/**
 * EXPLICIT USER DELETE ONLY:
 * Deletes a single persisted record. Must NEVER be invoked by logout or session-expired handlers.
 */
export async function deletePersistentRecordExplicitly(
  ownerId: string,
  key: string
): Promise<void> {
  await activeDriver.delete(buildScopedStorageKey(ownerId, key));
}

/**
 * EXPLICIT USER DELETE ONLY:
 * Deletes all locally cached records for a specific ownerId ONLY after explicit user confirmation.
 * Must NEVER be invoked by logout or session-expired handlers.
 */
export async function clearAllUserDataExplicitly(ownerId: string): Promise<number> {
  return activeDriver.deleteAllByOwner(ownerId);
}

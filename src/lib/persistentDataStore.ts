import type { AuthUser } from '../types/mis';

/**
 * Decoupled Client-Side Persistent Data Vault (IndexedDB + localStorage + BroadcastChannel).
 *
 * CRITICAL INVARIANTS:
 * 1. All user/organization data is keyed by ownerId (`org:<orgId>` or `usr:<userId>`),
 *    completely independent of auth tokens and login state.
 * 2. Session expiry, Logout, or Re-login MUST NEVER call `deletePersistentRecordExplicitly`
 *    or `clearAllUserDataExplicitly`.
 * 3. An empty server response (e.g. after server restart) MUST NEVER overwrite non-empty local data.
 * 4. When both local and server have records, they are merged by `id` + `updatedAt` (latest wins),
 *    respecting only explicitly user-deleted IDs.
 */

export const PERSISTENT_DB_NAME = 'ImpactMIS_PersistentVault';
export const PERSISTENT_DB_VERSION = 1;
export const PERSISTENT_STORE_NAME = 'records';
export const LAST_PROFILE_META_KEY = 'impactmis_last_profile_meta_v1';
export const ACTIVE_OWNER_KEY = 'impactmis_active_data_owner_v1';
export const FULL_SNAPSHOT_KEY = 'full_workspace_snapshot_v1';
export const EXPLICIT_DELETIONS_KEY = 'explicit_deleted_ids_v1';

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

export interface StoredWorkspaceSnapshot {
  format: string;
  exportedAt: string;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  totalRows: number;
  operationalRows: number;
  tableCounts: Record<string, number>;
  chunks: unknown[];
}

export interface PersistentStorageDriver {
  get<T>(storageKey: string): Promise<PersistentEnvelope<T> | null>;
  put<T>(envelope: PersistentEnvelope<T>): Promise<void>;
  delete(storageKey: string): Promise<void>;
  getAllByOwner(ownerId: string): Promise<PersistentEnvelope<unknown>[]>;
  deleteAllByOwner(ownerId: string): Promise<number>;
}

const KNOWN_COLLECTION_KEYS = new Set([
  'projects',
  'activities',
  'targets',
  'indicators',
  'districts',
  'talukas',
  'villages',
  'grants',
  'entries',
  'transactions',
  'ucBudgetHeads',
  'forms',
  'templates',
  'submissions',
  'dailyEntries',
  'staff',
  'users',
  'widgets',
  'reports',
  'schedules',
  'tenants',
  'organizations',
  'records',
  'items',
]);

const NON_OPERATIONAL_TABLES = new Set(['organizations', 'users']);

export function buildScopedStorageKey(ownerId: string, key: string): string {
  const cleanOwner = String(ownerId || 'anonymous').trim();
  const cleanKey = String(key || 'default').trim();
  return `impactmis_data_${cleanOwner}::${cleanKey}`;
}

export function buildLegacyScopedStorageKey(ownerId: string, key: string): string {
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
 * Persists ONLY non-secret profile display metadata so the app can hydrate cleanly
 * after reload without ever storing passwords or auth tokens.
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
 * Removes ONLY the active profile pointer (used on explicit Sign Out / Switch Account).
 * NEVER deletes the underlying IndexedDB records!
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

// ============================================================
// Multi-Tab Broadcast Notification (non-destructive sync)
// ============================================================
let vaultChannel: BroadcastChannel | null = null;

function getVaultChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!vaultChannel) {
    try {
      vaultChannel = new BroadcastChannel('impactmis_persistent_vault_v1');
    } catch {
      return null;
    }
  }
  return vaultChannel;
}

export function notifyVaultUpdated(ownerId: string, key: string): void {
  try {
    getVaultChannel()?.postMessage({ type: 'VAULT_UPDATED', ownerId, key, at: Date.now() });
  } catch {
    // ignore broadcast failures
  }
}

export function subscribeVaultUpdates(
  ownerId: string,
  key: string,
  onUpdate: () => void
): () => void {
  const ch = getVaultChannel();
  if (!ch) return () => {};
  const handler = (event: MessageEvent) => {
    const msg = event.data as { type?: string; ownerId?: string; key?: string } | null;
    if (msg?.type === 'VAULT_UPDATED' && msg.ownerId === ownerId && msg.key === key) {
      onUpdate();
    }
  };
  ch.addEventListener('message', handler);
  return () => ch.removeEventListener('message', handler);
}

// ============================================================
// Pure Payload Inspection & Timestamp-Based Merge Engine
// ============================================================

function extractTimestampMs(item: unknown): number {
  if (!item || typeof item !== 'object') return 0;
  const rec = item as Record<string, unknown>;
  const candidates = [
    rec.updatedAt,
    rec.updated_at,
    rec.modifiedAt,
    rec.modified_at,
    rec.reviewedAt,
    rec.reviewed_at,
    rec.createdAt,
    rec.created_at,
    rec.submittedAt,
    rec.submitted_at,
  ];
  for (const val of candidates) {
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim()) {
      const parsed = Date.parse(val);
      if (!Number.isNaN(parsed)) return parsed;
    }
  }
  return 0;
}

function extractRecordId(item: unknown): string | null {
  if (!item || typeof item !== 'object') return null;
  const rec = item as Record<string, unknown>;
  const id = rec.id ?? rec.client_submission_id ?? rec.client_entry_id ?? rec.code;
  if (typeof id === 'string' && id.trim()) return id.trim();
  if (typeof id === 'number' && Number.isFinite(id)) return String(id);
  return null;
}

/**
 * Counts user-visible records inside an API response payload (either top-level array
 * or known collection properties such as `projects`, `activities`, `villages`, `grants`, etc.).
 */
export function countPayloadRecords(payload: unknown): number {
  if (Array.isArray(payload)) return payload.length;
  if (!payload || typeof payload !== 'object') return 0;
  let total = 0;
  for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
    if (Array.isArray(v) && (KNOWN_COLLECTION_KEYS.has(k) || v.length > 0)) {
      total += v.length;
    }
  }
  return total;
}

/**
 * Computes operational (non-org/non-user) record count in an OrganizationBackupBundle.
 */
export function countOperationalSnapshotRows(tableCounts: Record<string, number> | undefined): number {
  if (!tableCounts || typeof tableCounts !== 'object') return 0;
  let total = 0;
  for (const [table, count] of Object.entries(tableCounts)) {
    if (!NON_OPERATIONAL_TABLES.has(table)) {
      total += Number(count || 0);
    }
  }
  return total;
}

/**
 * Merges local and server arrays by record `id` + `updatedAt` timestamp (latest wins).
 * - Preserves local records missing on server unless explicitly deleted by the user.
 * - Never wipes local records when server returns an empty array `[]`.
 */
export function mergeRecordsByIdAndTimestamp<T>(
  localItems: T[],
  serverItems: T[],
  explicitlyDeletedIds: ReadonlySet<string> = new Set()
): { merged: T[]; localOnlyCount: number } {
  const byId = new Map<string, { item: T; ts: number; source: 'local' | 'server' }>();
  const unkeyed: T[] = [];
  let localOnlyCount = 0;

  for (const item of serverItems) {
    const id = extractRecordId(item);
    if (!id) {
      unkeyed.push(item);
      continue;
    }
    if (explicitlyDeletedIds.has(id)) continue;
    byId.set(id, { item, ts: extractTimestampMs(item), source: 'server' });
  }

  for (const item of localItems) {
    const id = extractRecordId(item);
    if (!id) {
      if (serverItems.length === 0) unkeyed.push(item);
      continue;
    }
    if (explicitlyDeletedIds.has(id)) continue;

    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, { item, ts: extractTimestampMs(item), source: 'local' });
      localOnlyCount++;
    } else {
      const localTs = extractTimestampMs(item);
      // Latest timestamp wins; ties keep server version
      if (localTs > existing.ts) {
        byId.set(id, { item, ts: localTs, source: 'local' });
      }
    }
  }

  const merged = [...Array.from(byId.values()).map((entry) => entry.item), ...unkeyed];
  return { merged, localOnlyCount };
}

export interface ApiPayloadMergeResult<T> {
  merged: T;
  preservedLocalData: boolean;
  needsServerSync: boolean;
}

/**
 * Safely reconciles a cached local API payload with a fresh server API response:
 * - If server returns empty (`[]` or all collections empty) while local has non-empty records,
 *   keeps the local records and flags `needsServerSync = true` so the app can push them back.
 * - If both have records, merges collection arrays by `id` + `updatedAt` (latest wins).
 */
export function mergeApiPayloads<T>(
  localPayload: T | null | undefined,
  serverPayload: T,
  explicitlyDeletedIds: ReadonlySet<string> = new Set()
): ApiPayloadMergeResult<T> {
  if (localPayload === null || localPayload === undefined) {
    return { merged: serverPayload, preservedLocalData: false, needsServerSync: false };
  }

  // Case 1: Top-level array response
  if (Array.isArray(localPayload) && Array.isArray(serverPayload)) {
    const { merged, localOnlyCount } = mergeRecordsByIdAndTimestamp(
      localPayload,
      serverPayload,
      explicitlyDeletedIds
    );
    const serverEmpty = serverPayload.length === 0 && merged.length > 0;
    return {
      merged: merged as unknown as T,
      preservedLocalData: serverEmpty || localOnlyCount > 0,
      needsServerSync: serverEmpty || localOnlyCount > 0,
    };
  }

  // Case 2: Structured object response (e.g. { projects: [...], unrestricted: true })
  if (
    typeof localPayload === 'object' &&
    typeof serverPayload === 'object' &&
    !Array.isArray(localPayload) &&
    !Array.isArray(serverPayload)
  ) {
    const localObj = localPayload as Record<string, unknown>;
    const serverObj = serverPayload as Record<string, unknown>;
    const localCount = countPayloadRecords(localObj);
    const serverCount = countPayloadRecords(serverObj);

    // If neither payload holds known collections, prefer the fresh server object
    if (localCount === 0 && serverCount === 0) {
      return { merged: serverPayload, preservedLocalData: false, needsServerSync: false };
    }

    const out: Record<string, unknown> = { ...serverObj };
    let totalLocalOnly = 0;

    for (const key of Object.keys(localObj)) {
      const localVal = localObj[key];
      const serverVal = serverObj[key];
      if (Array.isArray(localVal) && Array.isArray(serverVal)) {
        const { merged, localOnlyCount } = mergeRecordsByIdAndTimestamp(
          localVal,
          serverVal,
          explicitlyDeletedIds
        );
        out[key] = merged;
        totalLocalOnly += localOnlyCount;
      } else if (Array.isArray(localVal) && localVal.length > 0 && serverVal === undefined) {
        out[key] = localVal;
        totalLocalOnly += localVal.length;
      }
    }

    const mergedCount = countPayloadRecords(out);
    const preserved = totalLocalOnly > 0 || (serverCount === 0 && mergedCount > 0);
    return {
      merged: out as T,
      preservedLocalData: preserved,
      needsServerSync: preserved,
    };
  }

  return { merged: serverPayload, preservedLocalData: false, needsServerSync: false };
}

// ============================================================
// Storage Drivers (Memory for tests + IndexedDB for browser)
// ============================================================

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
  notifyVaultUpdated(ownerId, key);
  return envelope;
}

export async function loadPersistentRecord<T>(
  ownerId: string,
  key: string
): Promise<PersistentEnvelope<T> | null> {
  try {
    const primaryKey = buildScopedStorageKey(ownerId, key);
    const primary = await activeDriver.get<T>(primaryKey);
    if (primary) return primary;

    // Seamless backward-compatible fallback for records saved under the pre-prefix key format
    const legacyKey = buildLegacyScopedStorageKey(ownerId, key);
    const legacy = await activeDriver.get<T>(legacyKey);
    if (legacy) {
      const migrated: PersistentEnvelope<T> = {
        ...legacy,
        storageKey: primaryKey,
      };
      void activeDriver.put(migrated).catch(() => {});
      return migrated;
    }
    return null;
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
 * Records user-initiated deletions in a single IndexedDB write so merge reconciliation knows
 * the user intentionally deleted these records (never called on logout/login).
 */
export async function recordExplicitDeletions(
  ownerId: string,
  recordIds: string[]
): Promise<void> {
  const cleanIds = recordIds.map((id) => String(id || '').trim()).filter(Boolean);
  if (cleanIds.length === 0) return;
  const existing = await loadPersistentRecord<string[]>(ownerId, EXPLICIT_DELETIONS_KEY);
  const next = new Set(existing?.value ?? []);
  for (const id of cleanIds) {
    next.add(id);
  }
  const list = Array.from(next).slice(-25000);
  await savePersistentRecord(ownerId, EXPLICIT_DELETIONS_KEY, list);
}

export async function recordExplicitDeletion(ownerId: string, recordId: string): Promise<void> {
  await recordExplicitDeletions(ownerId, [recordId]);
}

/**
 * Explicitly purges deleted finance transactions and/or grants from both the
 * explicit-deletions tombstone list and any cached `/api/finance*` or
 * `/api/default-forms/expenditure` payloads in IndexedDB so locally-cached rows
 * are removed immediately and never resurrected on reload.
 */
export async function purgeCachedFinanceRecords(
  ownerId: string,
  options: {
    transactionIds?: string[];
    grantIds?: string[];
    deleteAllTransactions?: boolean;
    deleteAllGrants?: boolean;
  }
): Promise<void> {
  const txIdSet = new Set(
    (options.transactionIds ?? []).map((id) => String(id || '').trim()).filter(Boolean)
  );
  const grantIdSet = new Set(
    (options.grantIds ?? []).map((id) => String(id || '').trim()).filter(Boolean)
  );
  const allTombstones = [...txIdSet, ...grantIdSet];
  if (allTombstones.length > 0) {
    await recordExplicitDeletions(ownerId, allTombstones);
  }

  const allRecords = await listPersistentRecordsForOwner(ownerId);
  for (const env of allRecords) {
    if (
      env.key.startsWith('api:/api/finance') &&
      env.value &&
      typeof env.value === 'object' &&
      Array.isArray((env.value as Record<string, unknown>).transactions)
    ) {
      const payload = env.value as { transactions: Record<string, unknown>[] };
      const nextTransactions = options.deleteAllTransactions
        ? []
        : payload.transactions.filter((item) => {
            const id = extractRecordId(item);
            return !id || !txIdSet.has(id);
          });
      if (nextTransactions.length !== payload.transactions.length) {
        await savePersistentRecord(ownerId, env.key, {
          ...payload,
          transactions: nextTransactions,
        });
      }
    } else if (
      env.key.startsWith('api:/api/default-forms/expenditure') &&
      env.value &&
      typeof env.value === 'object' &&
      Array.isArray((env.value as Record<string, unknown>).grants)
    ) {
      const payload = env.value as { grants: Record<string, unknown>[] };
      const nextGrants = options.deleteAllGrants
        ? []
        : payload.grants.filter((item) => {
            const id = extractRecordId(item);
            return !id || !grantIdSet.has(id);
          });
      if (nextGrants.length !== payload.grants.length) {
        await savePersistentRecord(ownerId, env.key, {
          ...payload,
          grants: nextGrants,
        });
      }
    } else if (
      env.key === FULL_SNAPSHOT_KEY &&
      env.value &&
      typeof env.value === 'object' &&
      Array.isArray((env.value as StoredWorkspaceSnapshot).chunks)
    ) {
      const snap = env.value as StoredWorkspaceSnapshot;
      let changed = false;
      const nextTableCounts: Record<string, number> = {};
      const nextChunks: unknown[] = [];

      for (const rawChunk of snap.chunks) {
        if (!rawChunk || typeof rawChunk !== 'object') {
          nextChunks.push(rawChunk);
          continue;
        }
        const chunk = rawChunk as {
          tableName?: string;
          rowCount?: number;
          rows?: Record<string, unknown>[];
        };
        const tbl = String(chunk.tableName ?? '');
        const rows = Array.isArray(chunk.rows) ? chunk.rows : [];
        let filteredRows = rows;

        if (tbl === 'financial_transactions') {
          if (options.deleteAllTransactions) {
            filteredRows = [];
          } else if (txIdSet.size > 0) {
            filteredRows = rows.filter((r) => {
              const id = extractRecordId(r);
              return !id || !txIdSet.has(id);
            });
          }
        } else if (tbl === 'grants') {
          if (options.deleteAllGrants) {
            filteredRows = [];
          } else if (grantIdSet.size > 0) {
            filteredRows = rows.filter((r) => {
              const id = extractRecordId(r);
              return !id || !grantIdSet.has(id);
            });
          }
        }

        if (filteredRows.length !== rows.length) {
          changed = true;
        }
        if (filteredRows.length > 0) {
          nextChunks.push({ ...chunk, rows: filteredRows, rowCount: filteredRows.length });
          nextTableCounts[tbl] = (nextTableCounts[tbl] ?? 0) + filteredRows.length;
        }
      }

      if (changed) {
        const totalRows = Object.values(nextTableCounts).reduce((sum, n) => sum + n, 0);
        const operationalRows = countOperationalSnapshotRows(nextTableCounts);
        await savePersistentRecord(ownerId, FULL_SNAPSHOT_KEY, {
          ...snap,
          chunks: nextChunks,
          tableCounts: nextTableCounts,
          totalRows,
          operationalRows,
        });
      }
    }
  }
}

/**
 * Explicitly purges deleted Projects, Activities, Indicator Targets, and Operational Villages
 * from IndexedDB tombstones, cached `/api/projects`, `/api/activities`, `/api/targets`,
 * `/api/geography` payloads, and `full_workspace_snapshot_v1`.
 * Only called on explicit user delete actions so records never resurrect on reload while
 * non-deleted records remain permanently protected.
 */
export async function purgeCachedProjectRecords(
  ownerId: string,
  options: {
    projectIds?: string[];
    activityIds?: string[];
    targetIds?: string[];
    villageIds?: string[];
  }
): Promise<void> {
  const projectIdSet = new Set(
    (options.projectIds ?? []).map((id) => String(id || '').trim()).filter(Boolean)
  );
  const activityIdSet = new Set(
    (options.activityIds ?? []).map((id) => String(id || '').trim()).filter(Boolean)
  );
  const targetIdSet = new Set(
    (options.targetIds ?? []).map((id) => String(id || '').trim()).filter(Boolean)
  );
  const villageIdSet = new Set(
    (options.villageIds ?? []).map((id) => String(id || '').trim()).filter(Boolean)
  );

  const allTombstones = [...projectIdSet, ...activityIdSet, ...targetIdSet, ...villageIdSet];
  if (allTombstones.length > 0) {
    await recordExplicitDeletions(ownerId, allTombstones);
  }

  const allRecords = await listPersistentRecordsForOwner(ownerId);
  for (const env of allRecords) {
    if (
      env.key.startsWith('api:/api/projects') &&
      projectIdSet.size > 0 &&
      env.value &&
      typeof env.value === 'object' &&
      Array.isArray((env.value as Record<string, unknown>).projects)
    ) {
      const payload = env.value as { projects: Record<string, unknown>[] };
      const nextProjects = payload.projects.filter((item) => {
        const id = extractRecordId(item);
        return !id || !projectIdSet.has(id);
      });
      if (nextProjects.length !== payload.projects.length) {
        await savePersistentRecord(ownerId, env.key, { ...payload, projects: nextProjects });
      }
    } else if (
      env.key.startsWith('api:/api/activities') &&
      (activityIdSet.size > 0 || projectIdSet.size > 0) &&
      env.value &&
      typeof env.value === 'object' &&
      Array.isArray((env.value as Record<string, unknown>).activities)
    ) {
      const payload = env.value as { activities: Record<string, unknown>[] };
      const nextActivities = payload.activities.filter((item) => {
        const id = extractRecordId(item);
        const pId = String(item.projectId ?? item.project_id ?? '').trim();
        if (id && activityIdSet.has(id)) return false;
        if (pId && projectIdSet.has(pId)) return false;
        return true;
      });
      if (nextActivities.length !== payload.activities.length) {
        await savePersistentRecord(ownerId, env.key, { ...payload, activities: nextActivities });
      }
    } else if (
      env.key.startsWith('api:/api/targets') &&
      (targetIdSet.size > 0 || projectIdSet.size > 0) &&
      env.value &&
      typeof env.value === 'object' &&
      Array.isArray((env.value as Record<string, unknown>).targets)
    ) {
      const payload = env.value as { targets: Record<string, unknown>[] };
      const nextTargets = payload.targets.filter((item) => {
        const id = extractRecordId(item);
        const pId = String(item.projectId ?? item.project_id ?? '').trim();
        if (id && targetIdSet.has(id)) return false;
        if (pId && projectIdSet.has(pId)) return false;
        return true;
      });
      if (nextTargets.length !== payload.targets.length) {
        await savePersistentRecord(ownerId, env.key, { ...payload, targets: nextTargets });
      }
    } else if (
      env.key.startsWith('api:/api/geography') &&
      villageIdSet.size > 0 &&
      env.value &&
      typeof env.value === 'object' &&
      Array.isArray((env.value as Record<string, unknown>).villages)
    ) {
      const payload = env.value as { villages: Record<string, unknown>[] };
      const nextVillages = payload.villages.filter((item) => {
        const id = extractRecordId(item);
        return !id || !villageIdSet.has(id);
      });
      if (nextVillages.length !== payload.villages.length) {
        await savePersistentRecord(ownerId, env.key, { ...payload, villages: nextVillages });
      }
    } else if (
      env.key === FULL_SNAPSHOT_KEY &&
      env.value &&
      typeof env.value === 'object' &&
      Array.isArray((env.value as StoredWorkspaceSnapshot).chunks)
    ) {
      const snap = env.value as StoredWorkspaceSnapshot;
      let changed = false;
      const nextTableCounts: Record<string, number> = {};
      const nextChunks: unknown[] = [];

      for (const rawChunk of snap.chunks) {
        if (!rawChunk || typeof rawChunk !== 'object') {
          nextChunks.push(rawChunk);
          continue;
        }
        const chunk = rawChunk as {
          tableName?: string;
          rowCount?: number;
          rows?: Record<string, unknown>[];
        };
        const tbl = String(chunk.tableName ?? '');
        const rows = Array.isArray(chunk.rows) ? chunk.rows : [];
        let filteredRows = rows;

        if (tbl === 'projects' && projectIdSet.size > 0) {
          filteredRows = rows.filter((r) => {
            const id = extractRecordId(r);
            return !id || !projectIdSet.has(id);
          });
        } else if (tbl === 'activities' && (activityIdSet.size > 0 || projectIdSet.size > 0)) {
          filteredRows = rows.filter((r) => {
            const id = extractRecordId(r);
            const pId = String(r.project_id ?? r.projectId ?? '').trim();
            if (id && activityIdSet.has(id)) return false;
            if (pId && projectIdSet.has(pId)) return false;
            return true;
          });
        } else if (tbl === 'targets' && (targetIdSet.size > 0 || projectIdSet.size > 0)) {
          filteredRows = rows.filter((r) => {
            const id = extractRecordId(r);
            const pId = String(r.project_id ?? r.projectId ?? '').trim();
            if (id && targetIdSet.has(id)) return false;
            if (pId && projectIdSet.has(pId)) return false;
            return true;
          });
        } else if (tbl === 'villages' && villageIdSet.size > 0) {
          filteredRows = rows.filter((r) => {
            const id = extractRecordId(r);
            return !id || !villageIdSet.has(id);
          });
        } else if (
          projectIdSet.size > 0 &&
          (tbl === 'grants' ||
            tbl === 'financial_transactions' ||
            tbl === 'daily_activity_entries' ||
            tbl === 'form_submissions' ||
            tbl === 'form_templates')
        ) {
          filteredRows = rows.filter((r) => {
            const pId = String(r.project_id ?? r.projectId ?? '').trim();
            return !pId || !projectIdSet.has(pId);
          });
        }

        if (filteredRows.length !== rows.length) {
          changed = true;
        }
        if (filteredRows.length > 0) {
          nextChunks.push({ ...chunk, rows: filteredRows, rowCount: filteredRows.length });
          nextTableCounts[tbl] = (nextTableCounts[tbl] ?? 0) + filteredRows.length;
        }
      }

      if (changed) {
        const totalRows = Object.values(nextTableCounts).reduce((sum, n) => sum + n, 0);
        const operationalRows = countOperationalSnapshotRows(nextTableCounts);
        await savePersistentRecord(ownerId, FULL_SNAPSHOT_KEY, {
          ...snap,
          chunks: nextChunks,
          tableCounts: nextTableCounts,
          totalRows,
          operationalRows,
        });
      }
    }
  }
}

const PROTECTED_MASTER_TABLES = [
  'projects',
  'activities',
  'targets',
  'districts',
  'talukas',
  'villages',
] as const;

/**
 * Returns true if the local snapshot contains non-empty master tables (projects, targets,
 * villages, etc.) that completely disappeared on the server without an explicit delete.
 */
export function hasMissingCoreTablesOnServer(
  localCounts: Record<string, number> | undefined,
  serverCounts: Record<string, number> | undefined
): boolean {
  if (!localCounts) return false;
  for (const tbl of PROTECTED_MASTER_TABLES) {
    const localN = Number(localCounts[tbl] ?? 0);
    const serverN = Number(serverCounts?.[tbl] ?? 0);
    if (localN > 0 && serverN === 0) {
      return true;
    }
  }
  return false;
}

export async function getExplicitDeletions(ownerId: string): Promise<Set<string>> {
  const existing = await loadPersistentRecord<string[]>(ownerId, EXPLICIT_DELETIONS_KEY);
  return new Set(existing?.value ?? []);
}

/**
 * Saves a full restorable organization snapshot into IndexedDB.
 * SAFETY GUARD: Refuses to overwrite a richer local snapshot with an empty server snapshot
 * or one that lost an entire master-data table unless `allowShrink: true` (explicit user delete).
 */
export async function saveFullWorkspaceSnapshot(
  ownerId: string,
  bundle: Omit<StoredWorkspaceSnapshot, 'operationalRows'>,
  options: { allowShrink?: boolean } = {}
): Promise<{ saved: boolean; snapshot: StoredWorkspaceSnapshot }> {
  const operationalRows = countOperationalSnapshotRows(bundle.tableCounts);
  const incoming: StoredWorkspaceSnapshot = {
    ...bundle,
    operationalRows,
  };

  const existingEnv = await loadPersistentRecord<StoredWorkspaceSnapshot>(
    ownerId,
    FULL_SNAPSHOT_KEY
  );
  const existing = existingEnv?.value;

  if (
    existing &&
    !options.allowShrink &&
    ((existing.operationalRows > 0 && incoming.operationalRows === 0) ||
      hasMissingCoreTablesOnServer(existing.tableCounts, incoming.tableCounts))
  ) {
    // NEVER overwrite real local data with an empty or partially-wiped server snapshot!
    return { saved: false, snapshot: existing };
  }

  await savePersistentRecord(ownerId, FULL_SNAPSHOT_KEY, incoming);
  return { saved: true, snapshot: incoming };
}

export async function loadFullWorkspaceSnapshot(
  ownerId: string
): Promise<StoredWorkspaceSnapshot | null> {
  const env = await loadPersistentRecord<StoredWorkspaceSnapshot>(ownerId, FULL_SNAPSHOT_KEY);
  return env?.value ?? null;
}

/**
 * EXPLICIT USER DELETE ONLY:
 * Deletes a single persisted record. Must NEVER be invoked by logout, login, or session-expired handlers.
 */
export async function deletePersistentRecordExplicitly(
  ownerId: string,
  key: string
): Promise<void> {
  await activeDriver.delete(buildScopedStorageKey(ownerId, key));
  await activeDriver.delete(buildLegacyScopedStorageKey(ownerId, key));
  notifyVaultUpdated(ownerId, key);
}

/**
 * EXPLICIT USER DELETE ONLY:
 * Deletes all locally cached records for a specific ownerId ONLY after explicit user confirmation
 * ("Delete My Data"). Must NEVER be invoked by logout, login, or session-expired handlers.
 */
export async function clearAllUserDataExplicitly(ownerId: string): Promise<number> {
  const count = await activeDriver.deleteAllByOwner(ownerId);
  notifyVaultUpdated(ownerId, '*');
  return count;
}

import { openDB, type DBSchema } from 'idb';
import type { FormTemplate, Village } from '../types/mis';
import type { FieldActivitySchemaPayload, GeoLevel } from '../utils/dynamicEngine';

export interface QueuedSubmission {
  clientSubmissionId: string;
  userId: string;
  formId: string;
  formTitle: string;
  projectId: string;
  villageId: string | null;
  villageName: string | null;
  dataJson: Record<string, unknown>;
  gpsLat: number | null;
  gpsLng: number | null;
  collectedAt: string;
  syncStatus: 'PENDING_SYNC' | 'SYNCED' | 'FAILED';
  errorMessage?: string;
}

export interface QueuedDailyActivity {
  clientEntryId: string;
  userId: string;
  entryMode: 'DAILY' | 'ACTIVITY';
  targetId: string;
  targetTitle: string;
  projectId: string;
  activityId: string | null;
  geoLevel: GeoLevel;
  districtId: string | null;
  talukaId: string | null;
  villageId: string | null;
  villageName: string | null;
  activityDate: string;
  achievedQty: number;
  beneficiariesCount: number;
  remarks: string;
  gpsLat: number | null;
  gpsLng: number | null;
  photoBase64?: string | null;
  collectedAt: string;
  syncStatus: 'PENDING_SYNC' | 'SYNCED' | 'FAILED';
  errorMessage?: string;
}

interface MisOfflineDB extends DBSchema {
  cached_meta: {
    key: string;
    value: {
      userId: string;
      forms: FormTemplate[];
      villages: Village[];
      updatedAt: string;
    };
  };
  pending_submissions: {
    key: string;
    value: QueuedSubmission;
    indexes: { 'by-user': string };
  };
  cached_default_schema: {
    key: string;
    value: {
      userId: string;
      schema: FieldActivitySchemaPayload;
      updatedAt: string;
    };
  };
  pending_daily_activities: {
    key: string;
    value: QueuedDailyActivity;
    indexes: { 'by-user': string };
  };
}

const DB_NAME = 'impactmis_offline_v1';

async function getDb() {
  return openDB<MisOfflineDB>(DB_NAME, 2, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('cached_meta')) {
        db.createObjectStore('cached_meta', { keyPath: 'userId' });
      }
      if (!db.objectStoreNames.contains('pending_submissions')) {
        const store = db.createObjectStore('pending_submissions', {
          keyPath: 'clientSubmissionId',
        });
        store.createIndex('by-user', 'userId');
      }
      if (!db.objectStoreNames.contains('cached_default_schema')) {
        db.createObjectStore('cached_default_schema', { keyPath: 'userId' });
      }
      if (!db.objectStoreNames.contains('pending_daily_activities')) {
        const store = db.createObjectStore('pending_daily_activities', {
          keyPath: 'clientEntryId',
        });
        store.createIndex('by-user', 'userId');
      }
    },
  });
}

export async function cacheFormsAndVillages(
  userId: string,
  forms: FormTemplate[],
  villages: Village[]
) {
  const db = await getDb();
  await db.put('cached_meta', {
    userId,
    forms,
    villages,
    updatedAt: new Date().toISOString(),
  });
}

export async function getCachedFormsAndVillages(userId: string) {
  const db = await getDb();
  return db.get('cached_meta', userId);
}

export async function cacheDefaultFieldSchema(
  userId: string,
  schema: FieldActivitySchemaPayload
) {
  const db = await getDb();
  await db.put('cached_default_schema', {
    userId,
    schema,
    updatedAt: new Date().toISOString(),
  });
}

export async function getCachedDefaultFieldSchema(userId: string) {
  const db = await getDb();
  return db.get('cached_default_schema', userId);
}

export async function queueOfflineSubmission(sub: QueuedSubmission) {
  const db = await getDb();
  await db.put('pending_submissions', sub);
}

export async function getOfflineQueue(userId: string): Promise<QueuedSubmission[]> {
  const db = await getDb();
  const all = await db.getAllFromIndex('pending_submissions', 'by-user', userId);
  return all.sort((a, b) => b.collectedAt.localeCompare(a.collectedAt));
}

export async function removeSyncedFromQueue(clientIds: string[]) {
  const db = await getDb();
  const tx = db.transaction('pending_submissions', 'readwrite');
  for (const id of clientIds) {
    await tx.store.delete(id);
  }
  await tx.done;
}

export async function markQueueItemFailed(clientId: string, errorMessage: string) {
  const db = await getDb();
  const existing = await db.get('pending_submissions', clientId);
  if (existing) {
    await db.put('pending_submissions', {
      ...existing,
      syncStatus: 'FAILED',
      errorMessage,
    });
  }
}

export async function queueOfflineDailyActivity(entry: QueuedDailyActivity) {
  const db = await getDb();
  await db.put('pending_daily_activities', entry);
}

export async function getOfflineDailyActivityQueue(
  userId: string
): Promise<QueuedDailyActivity[]> {
  const db = await getDb();
  const all = await db.getAllFromIndex('pending_daily_activities', 'by-user', userId);
  return all.sort((a, b) => b.collectedAt.localeCompare(a.collectedAt));
}

export async function removeSyncedDailyActivities(clientIds: string[]) {
  const db = await getDb();
  const tx = db.transaction('pending_daily_activities', 'readwrite');
  for (const id of clientIds) {
    await tx.store.delete(id);
  }
  await tx.done;
}

export async function markDailyActivityFailed(clientId: string, errorMessage: string) {
  const db = await getDb();
  const existing = await db.get('pending_daily_activities', clientId);
  if (existing) {
    await db.put('pending_daily_activities', {
      ...existing,
      syncStatus: 'FAILED',
      errorMessage,
    });
  }
}

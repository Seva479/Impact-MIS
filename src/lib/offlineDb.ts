import { openDB, type DBSchema } from 'idb';
import type { FormTemplate, Village } from '../types/mis';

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
}

const DB_NAME = 'impactmis_offline_v1';

async function getDb() {
  return openDB<MisOfflineDB>(DB_NAME, 1, {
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

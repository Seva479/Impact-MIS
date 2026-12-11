import { desc, eq, inArray } from 'drizzle-orm';
import { pgDb, isCloudSqlEnabled } from './index.ts';
import {
  cloudUsers,
  financeEntries,
  ucBudgetHeadsPg,
  workspaceSnapshots,
} from './schema.ts';

export interface PgWorkspaceSnapshotData {
  snapshotKey: string;
  totalRows: number;
  chunksJson: string;
  updatedAt: Date;
}

export interface PgFinanceEntryInput {
  externalId: string;
  organizationId: string;
  userId?: number | null;
  entryType: string;
  projectId: string;
  grantId?: string | null;
  ucCategory?: string | null;
  budgetHead: string;
  voucherNumber?: string | null;
  transactionDate: string;
  amount: number;
  paymentMode?: string | null;
  vendorOrDonor?: string | null;
  status: string;
  remarks?: string | null;
}

export async function getOrCreateCloudUser(
  uid: string,
  email: string,
  fullName?: string | null
) {
  try {
    const result = await pgDb
      .insert(cloudUsers)
      .values({
        uid,
        email,
        fullName: fullName ?? null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: cloudUsers.uid,
        set: {
          email,
          fullName: fullName ?? null,
          updatedAt: new Date(),
        },
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Cloud SQL user upsert failed:', error);
    throw new Error('Database operation failed. Please try again later.', { cause: error });
  }
}

export async function saveWorkspaceSnapshotToPg(
  chunksJson: string,
  totalRows: number,
  userId?: number | null,
  snapshotKey = 'primary'
): Promise<void> {
  if (!isCloudSqlEnabled()) return;
  try {
    await pgDb
      .insert(workspaceSnapshots)
      .values({
        snapshotKey,
        userId: userId ?? null,
        totalRows,
        chunksJson,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: workspaceSnapshots.snapshotKey,
        set: {
          userId: userId ?? null,
          totalRows,
          chunksJson,
          updatedAt: new Date(),
        },
      });
  } catch (error) {
    console.error('Cloud SQL workspace snapshot save failed:', error);
    throw new Error('Database save failed. Please try again later.', { cause: error });
  }
}

export async function loadWorkspaceSnapshotFromPg(
  snapshotKey = 'primary'
): Promise<PgWorkspaceSnapshotData | null> {
  if (!isCloudSqlEnabled()) return null;
  try {
    const rows = await pgDb
      .select({
        snapshotKey: workspaceSnapshots.snapshotKey,
        totalRows: workspaceSnapshots.totalRows,
        chunksJson: workspaceSnapshots.chunksJson,
        updatedAt: workspaceSnapshots.updatedAt,
      })
      .from(workspaceSnapshots)
      .where(eq(workspaceSnapshots.snapshotKey, snapshotKey))
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Cloud SQL workspace snapshot load failed:', error);
    throw new Error('Database read failed. Please try again later.', { cause: error });
  }
}

export async function upsertUcBudgetHeadToPg(input: {
  externalId: string;
  organizationId: string;
  userId?: number | null;
  name: string;
  ucCategory: string;
}): Promise<void> {
  if (!isCloudSqlEnabled()) return;
  try {
    await pgDb
      .insert(ucBudgetHeadsPg)
      .values({
        externalId: input.externalId,
        organizationId: input.organizationId,
        userId: input.userId ?? null,
        name: input.name,
        ucCategory: input.ucCategory,
      })
      .onConflictDoUpdate({
        target: ucBudgetHeadsPg.externalId,
        set: {
          name: input.name,
          ucCategory: input.ucCategory,
        },
      });
  } catch (error) {
    console.error('Cloud SQL UC budget head sync failed:', error);
    throw new Error('Database save failed. Please try again later.', { cause: error });
  }
}

export async function deleteUcBudgetHeadFromPg(externalId: string): Promise<void> {
  if (!isCloudSqlEnabled()) return;
  try {
    await pgDb
      .delete(ucBudgetHeadsPg)
      .where(eq(ucBudgetHeadsPg.externalId, externalId));
  } catch (error) {
    console.error('Cloud SQL UC budget head delete failed:', error);
    throw new Error('Database delete failed. Please try again later.', { cause: error });
  }
}

export async function upsertFinanceEntryToPg(input: PgFinanceEntryInput): Promise<void> {
  if (!isCloudSqlEnabled()) return;
  try {
    await pgDb
      .insert(financeEntries)
      .values({
        externalId: input.externalId,
        organizationId: input.organizationId,
        userId: input.userId ?? null,
        entryType: input.entryType,
        projectId: input.projectId,
        grantId: input.grantId ?? null,
        ucCategory: input.ucCategory ?? null,
        budgetHead: input.budgetHead,
        voucherNumber: input.voucherNumber ?? null,
        transactionDate: input.transactionDate,
        amount: input.amount,
        paymentMode: input.paymentMode ?? null,
        vendorOrDonor: input.vendorOrDonor ?? null,
        status: input.status,
        remarks: input.remarks ?? null,
      })
      .onConflictDoUpdate({
        target: financeEntries.externalId,
        set: {
          entryType: input.entryType,
          ucCategory: input.ucCategory ?? null,
          budgetHead: input.budgetHead,
          amount: input.amount,
          status: input.status,
          remarks: input.remarks ?? null,
        },
      });
  } catch (error) {
    console.error('Cloud SQL finance entry sync failed:', error);
    throw new Error('Database save failed. Please try again later.', { cause: error });
  }
}

export async function deleteFinanceEntryFromPg(externalId: string): Promise<void> {
  if (!isCloudSqlEnabled()) return;
  try {
    await pgDb.delete(financeEntries).where(eq(financeEntries.externalId, externalId));
  } catch (error) {
    console.error('Cloud SQL finance entry delete failed:', error);
    throw new Error('Database delete failed. Please try again later.', { cause: error });
  }
}

export async function deleteFinanceEntriesFromPg(externalIds: string[]): Promise<void> {
  if (!isCloudSqlEnabled() || externalIds.length === 0) return;
  try {
    const chunkSize = 250;
    for (let i = 0; i < externalIds.length; i += chunkSize) {
      const chunk = externalIds.slice(i, i + chunkSize);
      await pgDb.delete(financeEntries).where(inArray(financeEntries.externalId, chunk));
    }
  } catch (error) {
    console.error('Cloud SQL bulk finance entries delete failed:', error);
    throw new Error('Database delete failed. Please try again later.', { cause: error });
  }
}

export async function listFinanceEntriesFromPg(organizationId?: string) {
  if (!isCloudSqlEnabled()) return [];
  try {
    if (organizationId) {
      return await pgDb
        .select()
        .from(financeEntries)
        .where(eq(financeEntries.organizationId, organizationId))
        .orderBy(desc(financeEntries.transactionDate), desc(financeEntries.id))
        .limit(500);
    }
    return await pgDb
      .select()
      .from(financeEntries)
      .orderBy(desc(financeEntries.transactionDate), desc(financeEntries.id))
      .limit(500);
  } catch (error) {
    console.error('Cloud SQL finance list failed:', error);
    throw new Error('Database read failed. Please try again later.', { cause: error });
  }
}

export async function listUcBudgetHeadsFromPg(organizationId?: string) {
  if (!isCloudSqlEnabled()) return [];
  try {
    if (organizationId) {
      return await pgDb
        .select()
        .from(ucBudgetHeadsPg)
        .where(eq(ucBudgetHeadsPg.organizationId, organizationId))
        .orderBy(ucBudgetHeadsPg.ucCategory, ucBudgetHeadsPg.name);
    }
    return await pgDb
      .select()
      .from(ucBudgetHeadsPg)
      .orderBy(ucBudgetHeadsPg.ucCategory, ucBudgetHeadsPg.name);
  } catch (error) {
    console.error('Cloud SQL UC budget heads list failed:', error);
    throw new Error('Database read failed. Please try again later.', { cause: error });
  }
}
